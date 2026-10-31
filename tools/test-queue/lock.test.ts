import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { releaseLock, tryLock } from './lock.ts';

const lockDir = () => join(mkdtempSync(join(tmpdir(), 'pb-test-queue-')), 'lock');
const alive = () => true;
const gone = () => false;

describe('tryLock', () => {
  it('takes a free lock and records its pid', () => {
    const dir = lockDir();
    expect(tryLock(dir, 101, alive)).toEqual({ locked: true });
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('101');
  });

  it('waits while a live run holds the lock, and names it', () => {
    const dir = lockDir();
    tryLock(dir, 101, alive);
    expect(tryLock(dir, 202, alive)).toEqual({ locked: false, holder: 101 });
  });

  it('takes over a lock whose run is gone', () => {
    const dir = lockDir();
    tryLock(dir, 101, alive);
    expect(tryLock(dir, 202, gone)).toEqual({ locked: true });
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('202');
  });
});

describe('releaseLock', () => {
  it('frees the lock of its own run', () => {
    const dir = lockDir();
    tryLock(dir, 101, alive);
    releaseLock(dir, 101);
    expect(existsSync(dir)).toBe(false);
  });

  it('leaves a lock that another run holds', () => {
    const dir = lockDir();
    tryLock(dir, 101, alive);
    releaseLock(dir, 202);
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('101');
  });
});
