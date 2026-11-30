/**
 * What a load run measured, put against the limits of the public release plan (piece P7): event
 * loop delay p99 under 100 ms, server memory under 1 GB, the farm page's interactions under 200 ms
 * on a phone, and no chat over 30 messages an hour by day.
 */

/** One reading a minute of the server and its control group. */
export interface Sample {
  atMs: number;
  /** The event loop delay over the minute before, as the server's health view gives it. */
  loopP99Ms: number;
  loopMaxMs: number;
  rssBytes: number;
  heapUsedBytes: number;
  /** CPU time the server's control group used since it started, in seconds. */
  cpuSeconds: number;
  /** Memory the server's control group holds, page cache included. */
  groupMemoryBytes: number;
}

/** A message a chat got: a new one, or an edit of one it had. */
export interface ChatMessageSeen {
  chat: string;
  atMs: number;
  kind: 'post' | 'edit';
}

export interface ChatHour {
  chat: string;
  /** Whole hours since the run started. */
  hour: number;
  posts: number;
  edits: number;
}

export interface Limit {
  name: string;
  measured: string;
  /** Null when the run did not measure it. */
  passed: boolean | null;
}

const LOOP_LIMIT_MS = 100;
const MEMORY_LIMIT_BYTES = 2 ** 30;
const INTERACTION_LIMIT_MS = 200;
const CHAT_LIMIT_PER_HOUR = 30;

/** The nearest-rank percentile, or null for no values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] ?? null;
}

/** What each chat got in each hour of the run, by chat and hour. */
export function chatHours(messages: readonly ChatMessageSeen[], startMs: number): ChatHour[] {
  const byKey = new Map<string, ChatHour>();
  for (const message of messages) {
    const hour = Math.floor((message.atMs - startMs) / 3_600_000);
    const key = `${message.chat}\u0000${hour}`;
    const entry = byKey.get(key) ?? { chat: message.chat, hour, posts: 0, edits: 0 };
    if (message.kind === 'post') entry.posts += 1;
    else entry.edits += 1;
    byKey.set(key, entry);
  }
  return [...byKey.values()].sort((a, b) => a.chat.localeCompare(b.chat) || a.hour - b.hour);
}

export function summarise(input: {
  samples: readonly Sample[];
  chat: readonly ChatMessageSeen[];
  startMs: number;
  /** Whether people are at work at this moment, in the farm's own hours. */
  isDay: (atMs: number) => boolean;
  /** The slowest interaction on the farm page on a phone, or null when not measured. */
  phoneInteractionMs: number | null;
}) {
  const { samples } = input;
  const p99s = samples.map((sample) => sample.loopP99Ms);
  const worstMinuteMs = Math.max(0, ...p99s);
  const minutesOver = p99s.filter((ms) => ms >= LOOP_LIMIT_MS).length;
  const first = samples[0];
  const last = samples.at(-1);
  const spanS = first !== undefined && last !== undefined ? (last.atMs - first.atMs) / 1000 : 0;
  const cpuS = first !== undefined && last !== undefined ? last.cpuSeconds - first.cpuSeconds : 0;
  const maxRssBytes = Math.max(0, ...samples.map((sample) => sample.rssBytes));

  const dayMessages = input.chat.filter((message) => input.isDay(message.atMs));
  const hours = chatHours(dayMessages, input.startMs);
  const busiest = hours.reduce<ChatHour | null>(
    (top, hour) => (top === null || hour.posts + hour.edits > top.posts + top.edits ? hour : top),
    null,
  );
  const busiestCount = busiest === null ? 0 : busiest.posts + busiest.edits;
  const mib = (bytes: number) => Math.round(bytes / 2 ** 20);

  const limits: Limit[] = [
    {
      name: 'event loop delay p99 under 100 ms',
      measured: `${worstMinuteMs} ms in the worst minute, ${minutesOver} of ${samples.length} minutes over`,
      // The limit is a 99th percentile: up to one minute in a hundred may cross it.
      passed: minutesOver <= Math.floor(samples.length / 100),
    },
    {
      name: 'server memory under 1 GB',
      measured: `${mib(maxRssBytes)} MiB at most`,
      passed: maxRssBytes < MEMORY_LIMIT_BYTES,
    },
    {
      name: 'farm page interaction under 200 ms on a phone',
      measured:
        input.phoneInteractionMs === null ? 'not measured' : `${input.phoneInteractionMs} ms`,
      passed:
        input.phoneInteractionMs === null ? null : input.phoneInteractionMs < INTERACTION_LIMIT_MS,
    },
    {
      name: 'no chat over 30 messages an hour by day',
      measured:
        busiest === null
          ? '0 in the busiest hour'
          : `${busiestCount} in the busiest hour (${busiest.chat})`,
      passed: busiestCount <= CHAT_LIMIT_PER_HOUR,
    },
  ];

  return {
    loop: {
      worstMinuteMs,
      minutesOver,
      medianMinuteMs: percentile(p99s, 50),
      maxMs: Math.max(0, ...samples.map((sample) => sample.loopMaxMs)),
    },
    cpu: { meanCores: spanS > 0 ? cpuS / spanS : 0 },
    memory: {
      maxRssBytes,
      lastRssBytes: last?.rssBytes ?? 0,
      maxHeapUsedBytes: Math.max(0, ...samples.map((sample) => sample.heapUsedBytes)),
      maxGroupBytes: Math.max(0, ...samples.map((sample) => sample.groupMemoryBytes)),
    },
    chat: chatHours(input.chat, input.startMs),
    limits,
  };
}

export type Summary = ReturnType<typeof summarise>;
