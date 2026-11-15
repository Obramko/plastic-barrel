import { describe, expect, it } from 'vitest';
import { type JobWithSpools, stretchesFromJobs } from './spool-history.ts';

const at = (day: number, hour = 0) => new Date(Date.UTC(2026, 10, day, hour));

function job(
  day: number,
  spoolIds: string[] | null,
  end: Partial<Pick<JobWithSpools, 'endedAt' | 'printedS'>> = {},
): JobWithSpools {
  return {
    startedAt: at(day, 8),
    endedAt: 'endedAt' in end ? (end.endedAt ?? null) : at(day, 12),
    printedS: end.printedS ?? null,
    spoolIds,
  };
}

describe('stretchesFromJobs', () => {
  it('makes one stretch of each run of jobs with the same one spool', () => {
    const jobs = [job(2, ['41']), job(3, ['41']), job(5, ['41']), job(6, ['52']), job(7, ['52'])];
    expect(stretchesFromJobs(jobs, null)).toEqual([
      { spoolId: '41', loadedAt: at(2, 8), unloadedAt: at(5, 12) },
      { spoolId: '52', loadedAt: at(6, 8), unloadedAt: at(7, 12) },
    ]);
  });

  it('takes the jobs in the order they began', () => {
    const jobs = [job(6, ['52']), job(2, ['41']), job(3, ['41'])];
    expect(stretchesFromJobs(jobs, null).map((s) => s.spoolId)).toEqual(['41', '52']);
  });

  it('breaks a run at a job with no spool, several or none known', () => {
    const jobs = [
      job(1, ['41']),
      job(2, []),
      job(3, ['41']),
      job(4, ['41', '52']),
      job(5, ['41']),
      job(6, null),
      job(7, ['41']),
    ];
    expect(stretchesFromJobs(jobs, null)).toEqual([
      { spoolId: '41', loadedAt: at(1, 8), unloadedAt: at(1, 12) },
      { spoolId: '41', loadedAt: at(3, 8), unloadedAt: at(3, 12) },
      { spoolId: '41', loadedAt: at(5, 8), unloadedAt: at(5, 12) },
      { spoolId: '41', loadedAt: at(7, 8), unloadedAt: at(7, 12) },
    ]);
  });

  it('counts a job that ended unseen to its start plus the time it printed, or its start', () => {
    expect(stretchesFromJobs([job(2, ['41'], { endedAt: null, printedS: 3600 })], null)).toEqual([
      { spoolId: '41', loadedAt: at(2, 8), unloadedAt: at(2, 9) },
    ]);
    expect(stretchesFromJobs([job(2, ['41'], { endedAt: null })], null)).toEqual([
      { spoolId: '41', loadedAt: at(2, 8), unloadedAt: at(2, 8) },
    ]);
  });

  it('ends a stretch before the next job begins', () => {
    const jobs = [job(2, ['41'], { endedAt: at(3, 10) }), job(3, ['52'])];
    expect(stretchesFromJobs(jobs, null)[0]).toEqual({
      spoolId: '41',
      loadedAt: at(2, 8),
      unloadedAt: at(3, 8),
    });
  });

  it('keeps only the jobs that began before the live record, and ends there', () => {
    const jobs = [job(10, ['41'], { endedAt: at(12, 10) }), job(12, ['52']), job(13, ['52'])];
    expect(stretchesFromJobs(jobs, at(12, 9))).toEqual([
      { spoolId: '41', loadedAt: at(10, 8), unloadedAt: at(12, 8) },
      { spoolId: '52', loadedAt: at(12, 8), unloadedAt: at(12, 9) },
    ]);
  });
});
