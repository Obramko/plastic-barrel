import type { Clock } from '@plastic-barrel/core';
import type { FarmSecretRepository } from '@plastic-barrel/db';
import { generateVAPIDKeys } from 'web-push';

/** The pair the farm signs its messages with (VAPID, RFC 8292), URL-safe base64. */
export interface PushKeyPair {
  publicKey: string;
  privateKey: string;
}

/**
 * The farm's own key pair for push (Web Push spec 3): made the first time a device needs it and kept
 * in `farm_secrets`, encrypted like the farm's other secrets. Only the public key leaves the server.
 */
export class PushKeys {
  readonly #secrets: Pick<FarmSecretRepository, 'get' | 'set'>;
  readonly #clock: Clock;
  #pair: Promise<PushKeyPair> | null = null;

  constructor(deps: { secrets: Pick<FarmSecretRepository, 'get' | 'set'>; clock: Clock }) {
    this.#secrets = deps.secrets;
    this.#clock = deps.clock;
  }

  /** The pair, one for the life of the farm. Callers at the same moment share one making of it. */
  pair(): Promise<PushKeyPair> {
    this.#pair ??= this.#load().catch((error: unknown) => {
      this.#pair = null;
      throw error;
    });
    return this.#pair;
  }

  async #load(): Promise<PushKeyPair> {
    const kept = await this.#secrets.get('push_vapid_keys');
    if (kept !== null) return JSON.parse(kept) as PushKeyPair;
    const made = generateVAPIDKeys();
    await this.#secrets.set('push_vapid_keys', JSON.stringify(made), this.#clock.now());
    return made;
  }
}
