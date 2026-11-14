import { FakeClock } from '@plastic-barrel/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { type SignInLock, SignInThrottle } from './sign-in-throttle.ts';

const MINUTE = 60_000;
const CAT_HOUSE = '203.0.113.7';
const ALLEY = '198.51.100.9';

let clock: FakeClock;
let locks: SignInLock[];
let throttle: SignInThrottle;

beforeEach(() => {
  clock = new FakeClock(new Date('2026-11-14T03:00:00Z'));
  locks = [];
  throttle = new SignInThrottle({ clock, onLock: (lock) => locks.push(lock) });
});

function failTimes(account: string, address: string, times: number) {
  let verdict = throttle.fail(account, address);
  for (let i = 1; i < times; i++) verdict = throttle.fail(account, address);
  return verdict;
}

describe('SignInThrottle', () => {
  it('lets four failures through and locks the account from that address at the fifth', () => {
    expect(failTimes('whiskers', CAT_HOUSE, 4)).toEqual({ locked: false });
    expect(throttle.check('whiskers', CAT_HOUSE)).toEqual({ locked: false });

    expect(throttle.fail('whiskers', CAT_HOUSE)).toEqual({ locked: true, retryAfterSec: 900 });
    expect(throttle.check('whiskers', CAT_HOUSE)).toEqual({ locked: true, retryAfterSec: 900 });
    expect(locks).toEqual([
      { account: 'whiskers', address: CAT_HOUSE, until: new Date('2026-11-14T03:15:00Z') },
    ]);
  });

  it('keeps the lock to that account and that address', () => {
    failTimes('whiskers', CAT_HOUSE, 5);
    expect(throttle.check('whiskers', ALLEY)).toEqual({ locked: false });
    expect(throttle.check('socks', CAT_HOUSE)).toEqual({ locked: false });
  });

  it('counts down the wait and lifts the lock after 15 minutes', () => {
    failTimes('whiskers', CAT_HOUSE, 5);
    clock.advance(10 * MINUTE + 500);
    expect(throttle.check('whiskers', CAT_HOUSE)).toEqual({ locked: true, retryAfterSec: 300 });
    clock.advance(5 * MINUTE);
    expect(throttle.check('whiskers', CAT_HOUSE)).toEqual({ locked: false });
    // A fresh count starts after the lock: one more failure does not lock again.
    expect(throttle.fail('whiskers', CAT_HOUSE)).toEqual({ locked: false });
  });

  it('forgets failures older than 15 minutes', () => {
    failTimes('whiskers', CAT_HOUSE, 4);
    clock.advance(15 * MINUTE);
    expect(failTimes('whiskers', CAT_HOUSE, 4)).toEqual({ locked: false });
  });

  it('resets the account counter on a success from that address', () => {
    failTimes('whiskers', CAT_HOUSE, 4);
    throttle.succeed('whiskers', CAT_HOUSE);
    expect(failTimes('whiskers', CAT_HOUSE, 4)).toEqual({ locked: false });
  });

  it('locks an address that fails across 20 accounts, and a success there does not reset it', () => {
    for (let i = 0; i < 19; i++) throttle.fail(`cat-${i}`, ALLEY);
    throttle.succeed('whiskers', ALLEY);
    expect(throttle.fail('cat-19', ALLEY)).toEqual({ locked: true, retryAfterSec: 900 });
    expect(throttle.check('anyone', ALLEY)).toEqual({ locked: true, retryAfterSec: 900 });
    expect(throttle.check('anyone', CAT_HOUSE)).toEqual({ locked: false });
    expect(locks).toEqual([
      { account: null, address: ALLEY, until: new Date('2026-11-14T03:15:00Z') },
    ]);
  });

  it('answers the longer wait when the account and the address are both locked', () => {
    failTimes('whiskers', ALLEY, 5);
    clock.advance(5 * MINUTE);
    for (let i = 0; i < 15; i++) throttle.fail(`cat-${i}`, ALLEY);
    expect(throttle.check('whiskers', ALLEY)).toEqual({ locked: true, retryAfterSec: 900 });
  });

  it('drops counters that ran out, so spraying does not grow memory forever', () => {
    for (let i = 0; i < 10; i++) throttle.fail(`cat-${i}`, `192.0.2.${i}`);
    expect(throttle.size()).toBe(20);
    clock.advance(15 * MINUTE);
    throttle.fail('whiskers', CAT_HOUSE);
    expect(throttle.size()).toBe(2);
  });
});
