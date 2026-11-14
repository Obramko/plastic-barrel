import type { Clock } from '@plastic-barrel/core';

const MINUTE = 60_000;

export interface SignInLimits {
  /** Failures of one account from one address that lock that account from there. */
  accountFailures: number;
  /** Failures from one address, across all accounts, that lock the address. */
  addressFailures: number;
  /** How long failures count, from the first one of a count. */
  windowMs: number;
  /** How long a lock lasts. */
  lockMs: number;
}

export const SIGN_IN_LIMITS: SignInLimits = {
  accountFailures: 5,
  addressFailures: 20,
  windowMs: 15 * MINUTE,
  lockMs: 15 * MINUTE,
};

export type SignInVerdict = { locked: false } | { locked: true; retryAfterSec: number };

/** A lock that has just started; `account` is null when the whole address is locked. */
export interface SignInLock {
  account: string | null;
  address: string;
  until: Date;
}

interface Counter {
  failures: number;
  since: number;
  lockedUntil: number;
}

/**
 * Counts failed password checks (sign-in and the current password of a password change) in memory,
 * per account and client address and per address across accounts, and locks either for a while.
 * The keys never depend on whether the account exists, so a lock tells nothing about accounts.
 * One server process holds the counters; a restart clears them.
 */
export class SignInThrottle {
  readonly #clock: Clock;
  readonly #limits: SignInLimits;
  readonly #onLock: (lock: SignInLock) => void;
  readonly #accounts = new Map<string, Counter>();
  readonly #addresses = new Map<string, Counter>();
  #lastSweep: number;

  constructor(options: {
    clock: Clock;
    limits?: SignInLimits;
    onLock?: (lock: SignInLock) => void;
  }) {
    this.#clock = options.clock;
    this.#limits = options.limits ?? SIGN_IN_LIMITS;
    this.#onLock = options.onLock ?? (() => {});
    this.#lastSweep = this.#now();
  }

  /** Whether a password check from this address for this account must be refused for now. */
  check(account: string, address: string): SignInVerdict {
    const now = this.#now();
    const until = Math.max(
      this.#accounts.get(accountKey(account, address))?.lockedUntil ?? 0,
      this.#addresses.get(address)?.lockedUntil ?? 0,
    );
    return until > now
      ? { locked: true, retryAfterSec: Math.ceil((until - now) / 1000) }
      : UNLOCKED;
  }

  /** Records a failed check; the answer says whether this failure started a lock. */
  fail(account: string, address: string): SignInVerdict {
    const now = this.#now();
    this.#sweep(now);
    if (
      this.#count(this.#accounts, accountKey(account, address), this.#limits.accountFailures, now)
    ) {
      this.#onLock({ account, address, until: new Date(now + this.#limits.lockMs) });
    }
    if (this.#count(this.#addresses, address, this.#limits.addressFailures, now)) {
      this.#onLock({ account: null, address, until: new Date(now + this.#limits.lockMs) });
    }
    return this.check(account, address);
  }

  /** A correct password resets that account's count from that address; the address count stays. */
  succeed(account: string, address: string): void {
    this.#accounts.delete(accountKey(account, address));
  }

  /** How many counters are held, for tests. */
  size(): number {
    return this.#accounts.size + this.#addresses.size;
  }

  #now(): number {
    return this.#clock.now().getTime();
  }

  /** Adds a failure; true when it reaches the limit and locks. */
  #count(counters: Map<string, Counter>, key: string, limit: number, now: number): boolean {
    let counter = counters.get(key);
    if (counter === undefined || this.#ranOut(counter, now)) {
      counter = { failures: 0, since: now, lockedUntil: 0 };
      counters.set(key, counter);
    }
    counter.failures += 1;
    if (counter.failures < limit) return false;
    // The count after the lock starts afresh once the lock ends.
    counter.failures = 0;
    counter.since = now + this.#limits.lockMs;
    counter.lockedUntil = now + this.#limits.lockMs;
    return true;
  }

  #ranOut(counter: Counter, now: number): boolean {
    return counter.lockedUntil <= now && counter.since + this.#limits.windowMs <= now;
  }

  /** Drops counters that ran out, at most once a window, so a spray of names does not pile up. */
  #sweep(now: number): void {
    if (now - this.#lastSweep < this.#limits.windowMs) return;
    this.#lastSweep = now;
    for (const counters of [this.#accounts, this.#addresses]) {
      for (const [key, counter] of counters) {
        if (this.#ranOut(counter, now)) counters.delete(key);
      }
    }
  }
}

const UNLOCKED: SignInVerdict = { locked: false };

function accountKey(account: string, address: string): string {
  return JSON.stringify([account, address]);
}
