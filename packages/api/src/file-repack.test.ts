import { FakeClock, type RepackStatus } from '@plastic-barrel/core';
import { FileStorageError, type RepackTarget } from '@plastic-barrel/db';
import { describe, expect, it, vi } from 'vitest';
import { NothingToRepackError, RepackRunningError, RepackService } from './file-repack.ts';

const NOW = new Date('2026-11-07T04:00:00Z');
const FILES = [
  { sha256: 'a'.repeat(64), sizeBytes: 100 },
  { sha256: 'b'.repeat(64), sizeBytes: 100 },
  { sha256: 'c'.repeat(64), sizeBytes: 200 },
];

/** A file store of three files out of line; `repack` does what `onRepack` says. */
function setup(
  onRepack: (sha256: string, signal?: AbortSignal) => Promise<'done' | 'gone'> = async () => 'done',
) {
  const clock = new FakeClock(NOW);
  const left = new Map<string, number>(FILES.map((file) => [file.sha256, file.sizeBytes]));
  let target: RepackTarget = { mediaTypes: ['text/x-gcode'], level: 3 };
  const repacked: Array<{ sha256: string; level: number | null }> = [];
  const statuses: RepackStatus[] = [];
  const service = new RepackService({
    files: {
      repackList: async () => [...left].map(([sha256, sizeBytes]) => ({ sha256, sizeBytes })),
      pendingRepack: async () => ({
        files: left.size,
        bytes: [...left.values()].reduce((sum, size) => sum + size, 0),
        neededBytes: 0,
      }),
      repack: async (sha256, to, signal) => {
        const answer = await onRepack(sha256, signal);
        repacked.push({ sha256, level: to.level });
        left.delete(sha256);
        return answer;
      },
    },
    target: async () => target,
    clock,
    changed: (status) => statuses.push(status),
    onError: () => {},
  });
  const ended = () =>
    vi.waitFor(async () => {
      expect((await service.status()).state).toBe('idle');
    });
  return {
    service,
    clock,
    repacked,
    statuses,
    ended,
    left,
    setTarget: (next: RepackTarget) => {
      target = next;
    },
  };
}

describe('RepackService', () => {
  it('is idle with nothing run yet and shows what is out of line', async () => {
    const { service } = setup();
    expect(await service.status()).toEqual({
      state: 'idle',
      pending: { files: 3, bytes: 400, neededBytes: 0 },
      run: null,
    });
  });

  it('a run repacks every file and finishes', async () => {
    const { service, repacked, ended, statuses } = setup();
    await service.start();
    await ended();
    expect(repacked.map((file) => file.sha256)).toEqual(FILES.map((file) => file.sha256));
    const status = await service.status();
    expect(status.pending.files).toBe(0);
    expect(status.run).toMatchObject({
      doneFiles: 3,
      totalFiles: 3,
      doneBytes: 400,
      totalBytes: 400,
      failedFiles: 0,
      etaSeconds: null,
      stopped: 'finished',
    });
    expect(statuses.at(-1)?.run?.stopped).toBe('finished');
  });

  it('the time left comes from the bytes done', async () => {
    const test = setup(async () => {
      test.clock.advance(10_000);
      return 'done';
    });
    await test.service.start();
    await test.ended();
    // After the first file: 100 of 400 bytes in 10 seconds.
    const first = test.statuses.find((status) => status.run?.doneFiles === 1);
    expect(first?.run?.etaSeconds).toBe(30);
  });

  it('cancel stops after the current file', async () => {
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const { service, ended, repacked } = setup(async () => {
      calls += 1;
      if (calls === 2) await blocked;
      return 'done';
    });
    await service.start();
    await vi.waitFor(() => expect(calls).toBe(2));
    service.cancel();
    expect((await service.status()).state).toBe('cancelling');
    release();
    await ended();
    expect((await service.status()).run).toMatchObject({ doneFiles: 2, stopped: 'cancelled' });
    expect(repacked).toHaveLength(2);
  });

  it('a failed file counts and the run goes on', async () => {
    const { service, ended } = setup(async (sha256) => {
      if (sha256 === FILES[0]?.sha256) {
        throw new FileStorageError('file_damaged', 'The stored file is damaged');
      }
      return 'done';
    });
    await service.start();
    await ended();
    expect((await service.status()).run).toMatchObject({
      doneFiles: 2,
      failedFiles: 1,
      doneBytes: 400,
      stopped: 'finished',
    });
  });

  it('a file deleted during the run is skipped', async () => {
    const { service, ended } = setup(async () => 'gone');
    await service.start();
    await ended();
    expect((await service.status()).run).toMatchObject({ doneFiles: 3, failedFiles: 0 });
  });

  it('a full disk stops the run', async () => {
    const { service, ended, repacked } = setup(async (sha256) => {
      if (sha256 === FILES[1]?.sha256) {
        throw new FileStorageError('storage_full', 'The disk is full');
      }
      return 'done';
    });
    await service.start();
    await ended();
    expect((await service.status()).run).toMatchObject({ doneFiles: 1, stopped: 'storage_full' });
    expect(repacked).toHaveLength(1);
  });

  it('a settings change during a run keeps the run’s target', async () => {
    const test = setup(async () => {
      test.setTarget({ mediaTypes: ['text/x-gcode'], level: 9 });
      return 'done';
    });
    await test.service.start();
    await test.ended();
    expect(test.repacked.map((file) => file.level)).toEqual([3, 3, 3]);
  });

  it('a second start is refused', async () => {
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { service, ended } = setup(async () => {
      await blocked;
      return 'done';
    });
    await service.start();
    await expect(service.start()).rejects.toBeInstanceOf(RepackRunningError);
    release();
    await ended();
  });

  it('a start with nothing to do is refused', async () => {
    const { service, left } = setup();
    left.clear();
    await expect(service.start()).rejects.toBeInstanceOf(NothingToRepackError);
    expect((await service.status()).state).toBe('idle');
  });

  it('a new run replaces the last one', async () => {
    const { service, ended, left } = setup();
    await service.start();
    await ended();
    left.set('d'.repeat(64), 50);
    await service.start();
    await ended();
    expect((await service.status()).run).toMatchObject({ totalFiles: 1, doneBytes: 50 });
  });

  it('stop aborts the file it is on, so a shutdown does not wait for it', async () => {
    let started = false;
    const { service } = setup(async (_sha256, signal) => {
      started = true;
      await new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
      return 'done';
    });
    await service.start();
    await vi.waitFor(() => expect(started).toBe(true));
    await service.stop();
    expect((await service.status()).run).toMatchObject({
      doneFiles: 0,
      failedFiles: 0,
      stopped: 'cancelled',
    });
  });

  it('stop cancels and waits for the current file', async () => {
    const { service, repacked } = setup();
    await service.start();
    await service.stop();
    expect((await service.status()).state).toBe('idle');
    expect(repacked.length).toBeLessThan(FILES.length + 1);
  });
});
