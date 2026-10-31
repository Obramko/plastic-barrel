import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type LockAttempt = { locked: true } | { locked: false; holder: number };

/**
 * Takes the lock directory for the run `pid`. `mkdir` is atomic, so only one run gets it. A lock whose
 * run no longer exists (killed, crashed) is taken over.
 */
export function tryLock(dir: string, pid: number, isAlive: (pid: number) => boolean): LockAttempt {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, 'pid'), String(pid));
      return { locked: true };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const holder = holderOf(dir);
    if (holder !== null && isAlive(holder)) return { locked: false, holder };
    rmSync(dir, { recursive: true, force: true });
  }
  return { locked: false, holder: holderOf(dir) ?? 0 };
}

/** Frees the lock only when the run `pid` holds it. */
export function releaseLock(dir: string, pid: number): void {
  if (holderOf(dir) === pid) rmSync(dir, { recursive: true, force: true });
}

function holderOf(dir: string): number | null {
  try {
    const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}
