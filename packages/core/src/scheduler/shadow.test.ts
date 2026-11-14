import { describe, expect, it } from 'vitest';
import type { LoggedDecision, PersonPick } from './loop.ts';
import { lastDecisionBefore, type ShadowStart, shadowComparison } from './shadow.ts';

const at = (time: string) => new Date(`2026-11-13T${time}Z`);

function entry(changes: Partial<LoggedDecision> = {}): LoggedDecision {
  return {
    printerId: 'luna',
    decidedAt: at('10:00:00'),
    mode: 'shadow',
    kind: 'start',
    reason: 'priority',
    plateId: 'mouse-shells',
    versionId: 'mouse-shells-v1',
    orderId: 'laser-mice',
    heatAt: at('10:10:00'),
    printAt: at('10:20:00'),
    endsAt: at('14:00:00'),
    awaitsConfirmation: false,
    explanation: [],
    ...changes,
  };
}

const empty = {
  plateId: null,
  versionId: null,
  orderId: null,
  heatAt: null,
  printAt: null,
  endsAt: null,
};

const left = (decidedAt: Date, reason = 'busy', printerId = 'luna'): LoggedDecision =>
  entry({ ...empty, printerId, decidedAt, kind: 'none', reason });

const waits = (decidedAt: Date, reason = 'no_demand'): LoggedDecision =>
  entry({ ...empty, decidedAt, kind: 'wait', reason });

const start = (time: string, plateId: string | null, printerId = 'luna'): ShadowStart => ({
  printerId,
  at: at(time),
  plateId,
});

function pick(time: string, changes: Partial<PersonPick> = {}): PersonPick {
  return {
    printerId: 'luna',
    pickedAt: at(time),
    by: { userId: 'u-tabby', username: 'tabby' },
    kind: 'confirm',
    plateId: 'mouse-shells',
    schedulerPlateId: 'mouse-shells',
    matched: true,
    ...changes,
  };
}

describe('lastDecisionBefore', () => {
  it('takes the printer’s last decision at or before each start, oldest start first', () => {
    const paired = lastDecisionBefore(
      [start('12:00:00', 'b'), start('10:05:00', 'a'), start('09:00:00', 'c', 'tiger')],
      [entry({ decidedAt: at('11:00:00') }), entry(), left(at('10:06:00'))],
    );
    expect(paired.map(({ start, decision }) => [start.plateId, decision?.decidedAt])).toEqual([
      ['c', undefined],
      ['a', at('10:00:00')],
      ['b', at('11:00:00')],
    ]);
    expect(paired[0]?.decision).toBeNull();
  });
});

describe('shadowComparison', () => {
  it('pairs a decision with the start that followed it: the same plate', () => {
    const [row, ...rest] = shadowComparison(
      [entry(), left(at('10:16:00'))],
      [start('10:15:00', 'mouse-shells')],
    );
    expect(rest).toEqual([]);
    expect(row?.match).toBe('same');
    expect(row?.decision.decidedAt).toEqual(at('10:00:00'));
    expect(row?.start?.at).toEqual(at('10:15:00'));
  });

  it('tells another plate, a wait a person overrode and nothing started', () => {
    const rows = shadowComparison(
      [
        entry({ decidedAt: at('08:00:00') }),
        left(at('08:30:00')),
        waits(at('12:00:00')),
        left(at('12:20:00')),
        entry({ decidedAt: at('16:00:00') }),
        left(at('17:00:00'), 'offline'),
      ],
      [start('08:20:00', 'wand-handles'), start('12:10:00', 'post-base')],
    );
    expect(rows.map((row) => [row.decision.decidedAt, row.match, row.start?.plateId])).toEqual([
      [at('08:00:00'), 'other', 'wand-handles'],
      [at('12:00:00'), 'would_wait', 'post-base'],
      [at('16:00:00'), 'nothing_started', undefined],
    ]);
  });

  it('an external file is never the same plate', () => {
    const [row] = shadowComparison([entry()], [start('10:15:00', null)]);
    expect(row?.match).toBe('other');
  });

  it('leaves out a decision the next one replaced before anyone started, and one still current', () => {
    const rows = shadowComparison(
      [
        entry({ decidedAt: at('10:00:00'), plateId: 'wand-handles' }),
        entry({ decidedAt: at('10:30:00') }),
        left(at('11:00:00')),
        entry({ decidedAt: at('13:00:00') }),
      ],
      [start('10:45:00', 'mouse-shells')],
    );
    expect(rows.map((row) => [row.decision.decidedAt, row.match])).toEqual([
      [at('10:30:00'), 'same'],
    ]);
  });

  it('leaves out a wait nobody overrode, decisions outside shadow mode and other printers’ starts', () => {
    const rows = shadowComparison(
      [
        waits(at('08:00:00')),
        left(at('09:00:00'), 'offline'),
        entry({ decidedAt: at('10:00:00'), mode: 'on' }),
        left(at('10:30:00')),
        left(at('11:00:00'), 'not_cleared'),
      ],
      [start('10:15:00', 'mouse-shells'), start('11:30:00', 'mouse-shells', 'tiger')],
    );
    expect(rows).toEqual([]);
  });

  it('carries the picks people made between the decision and the start', () => {
    const rows = shadowComparison(
      [
        entry({ decidedAt: at('10:00:00'), plateId: 'wand-handles' }),
        entry({ decidedAt: at('10:05:00') }),
        left(at('10:30:00')),
        entry({ decidedAt: at('12:00:00') }),
        left(at('12:30:00'), 'offline'),
      ],
      [start('10:20:00', 'mouse-shells')],
      [
        pick('09:00:00'),
        pick('10:02:00', { kind: 'switch' }),
        pick('10:10:00', { printerId: 'tiger' }),
        pick('12:10:00', { plateId: 'post-base', matched: false }),
      ],
    );
    expect(rows.map((row) => row.picks.map((p) => p.pickedAt))).toEqual([
      [at('10:02:00')],
      [at('12:10:00')],
    ]);
  });
});
