import { describe, expect, it } from 'vitest';
import { Farm, stateAt } from './farm-at.ts';
import { type History, TABLES } from './history.ts';

const T0 = Date.parse('2026-11-02T20:00:00Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000);

/**
 * Tabby prints a scratching post base of 6 hours from 20:00. A spool runs out at 00:30 and the
 * print waits for a person, still paused at 06:00 unless `resumedAt` says when it went on.
 */
function pausedFarm(resumedAt: number | null = null): Farm {
  const empty = Object.fromEntries(Object.keys(TABLES).map((key) => [key, []]));
  const history = {
    ...empty,
    printers: [{ id: 'tabby', name: 'Tabby', archived_at: null, mode: 'auto' }],
    versions: [{ id: 'post-v1', plate_id: 'post', duration_s: 6 * 3600 }],
    runs: [
      {
        id: 'run-1',
        printer_id: 'tabby',
        version_id: 'post-v1',
        created_at: at(-5),
        reached_at: { starting: at(0).toISOString(), printing: at(0).toISOString() },
        settled_at: null,
        yields: { base: 1 },
      },
    ],
    printerLog: [
      {
        printer_id: 'tabby',
        condition: 'paused',
        raised_at: at(270),
        cleared_at: resumedAt === null ? null : at(resumedAt),
      },
    ],
  } as unknown as History;
  return new Farm(history);
}

describe('the farm at a past moment', () => {
  it('ends a paused print its remaining time after now, as the printer reports it', () => {
    // 4.5 hours printed before the pause, 1.5 hours left whenever it resumes.
    const state = stateAt(pausedFarm(), 'tabby', at(600).getTime());
    expect(state).toMatchObject({ kind: 'busy', paused: true, endsAt: at(690) });
  });

  it('ends a print that resumed after a pause that much later', () => {
    // Paused from 00:30 to 06:00: the hour and a half left runs from 06:00.
    const state = stateAt(pausedFarm(600), 'tabby', at(620).getTime());
    expect(state).toMatchObject({ kind: 'busy', paused: false, endsAt: at(690) });
  });

  it('ends a print that runs at its start plus its print time', () => {
    const state = stateAt(pausedFarm(), 'tabby', at(120).getTime());
    expect(state).toMatchObject({ kind: 'busy', paused: false, endsAt: at(360) });
  });
});
