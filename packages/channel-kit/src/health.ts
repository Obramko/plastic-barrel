import { renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/**
 * How long a signal may stay quiet before the bot counts as unhealthy. A bot polls the farm every
 * 30 seconds and Telegram answers a long poll within 30 seconds, so this is four polls missed.
 */
export const HEALTH_MAX_AGE_MS = 120_000;

/** A signal that beats more often is written at most this often. */
const WRITE_EVERY_MS = 5_000;

/** The file a bot's heartbeat goes to, inside its own container: `telegram`, `google-chat`. */
export function healthFile(bot: string): string {
  return join(tmpdir(), `plastic-barrel-${bot}-health.json`);
}

export interface HeartbeatOptions {
  file: string;
  /** What must keep happening for the bot to be healthy, such as `telegram` and `farm`. */
  signals: readonly string[];
  clock: Clock;
  /** Writes the file; replaces it whole by default, so a reader never sees half of it. */
  write?: (file: string, text: string) => void;
  onError?: (error: unknown) => void;
}

/**
 * The bot's heartbeat for a container healthcheck: when each signal last happened, kept in a file
 * that `health-check.ts` reads. A bot that hangs, stops polling or cannot reach the farm stops
 * beating, and Docker marks its container unhealthy.
 */
export class Heartbeat {
  readonly #options: HeartbeatOptions;
  readonly #last = new Map<string, Date | null>();
  readonly #written = new Map<string, number>();

  constructor(options: HeartbeatOptions) {
    this.#options = options;
    for (const signal of options.signals) this.#last.set(signal, null);
  }

  beat(signal: string): void {
    const now = this.#options.clock.now();
    this.#last.set(signal, now);
    const written = this.#written.get(signal);
    if (written !== undefined && now.getTime() - written < WRITE_EVERY_MS) return;
    const text = JSON.stringify(Object.fromEntries(this.#last));
    try {
      (this.#options.write ?? replaceFile)(this.#options.file, text);
      this.#written.set(signal, now.getTime());
    } catch (error) {
      this.#options.onError?.(error);
    }
  }
}

/**
 * Beats `farm` on every answer of the farm that is not an error. The bot asks the farm every 30
 * seconds, so a farm that is down, or a token it no longer takes, stops the beat.
 */
export function beatOnFarmAnswers(client: Client, heartbeat: Pick<Heartbeat, 'beat'>): void {
  client.use({
    onResponse: ({ response }) => {
      if (response.ok) heartbeat.beat('farm');
    },
  });
}

function replaceFile(file: string, text: string): void {
  const next = `${file}.next`;
  writeFileSync(next, text);
  renameSync(next, file);
}

/** Whether a heartbeat file says the bot is healthy at `now`, and if not, which signal is late. */
export function healthOf(
  text: string | null,
  now: Date,
  maxAgeMs = HEALTH_MAX_AGE_MS,
): { healthy: boolean; detail: string } {
  let signals: Record<string, string | null>;
  try {
    signals = JSON.parse(text ?? '') as Record<string, string | null>;
  } catch {
    signals = {};
  }
  if (typeof signals !== 'object' || signals === null || Object.keys(signals).length === 0) {
    return { healthy: false, detail: 'no heartbeat yet' };
  }
  for (const [signal, at] of Object.entries(signals)) {
    if (at === null) return { healthy: false, detail: `no ${signal} yet` };
    const age = now.getTime() - new Date(at).getTime();
    if (!(age <= maxAgeMs)) {
      return { healthy: false, detail: `no ${signal} for ${Math.round(age / 1000)} s` };
    }
  }
  return { healthy: true, detail: 'healthy' };
}
