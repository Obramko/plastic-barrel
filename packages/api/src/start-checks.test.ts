import type { PrinterView } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import {
  filamentReasons,
  headStarts,
  notifiedReasons,
  slotsAsLoaded,
  toolReasons,
} from './start-checks.ts';

const spool = (id: string, remainingG: number | null = 800) => ({
  id,
  filamentId: `f-${id}`,
  material: 'PLA',
  colour: 'white',
  remainingG,
  initialG: 1000,
  source: 'spoolman' as const,
});
const head = (tool: number, change: object = {}) => ({
  tool,
  spool: null,
  untracked: null,
  untrackedLast: null,
  empty: null,
  ...change,
});
const twins = (t0: object, t1: object) =>
  ({ spool: spool('1'), tools: [head(0, t0), head(1, t1)] }) as unknown as PrinterView;
const slot = (number: number, grams: number, filamentProfileId = `p-${number + 1}`) => ({
  slot: number,
  grams,
  filamentProfileId,
  feed: 'tool' as const,
  nozzleC: null,
});
/** Two-colour mice: slot 0 prints filament 1, slot 1 filament 2. */
const mice = { slots: [slot(0, 30), slot(1, 12)] };
const profiles = [
  { id: 'p-1', filamentIds: ['f-1'] },
  { id: 'p-2', filamentIds: ['f-2'] },
] as never;
const list = (filamentProfileId: string) => ({
  untracked: { since: new Date(), entries: [{ filamentProfileId, namedColourIds: [] }] },
});
const emptied = { empty: { since: new Date(), by: 'by_hand' } };
const heads = (view: PrinterView, version: { slots: ReturnType<typeof slot>[] } = mice) =>
  filamentReasons(view, version, profiles).heads;

describe('the filament a start nobody watches needs (untracked filament per head 10.6)', () => {
  it('passes when every head has what its slot prints', () => {
    const right = filamentReasons(
      twins({ spool: spool('1') }, { spool: spool('2') }),
      mice,
      profiles,
    );
    expect(right.heads).toEqual([]);
    expect(right.short).toEqual([]);
    expect([...right.spools].map(([number, { id }]) => [number, id])).toEqual([
      [0, '1'],
      [1, '2'],
    ]);
    expect(heads(twins(list('p-1'), { spool: spool('2') }))).toEqual([]);
  });

  it('names the head each reason is about', () => {
    expect(heads(twins({ spool: spool('1') }, { spool: spool('3') }))).toEqual([
      { tool: 1, reasons: ['not_linked'] },
    ]);
    expect(heads(twins(list('p-2'), {}))).toEqual([
      { tool: 0, reasons: ['not_on_list'] },
      { tool: 1, reasons: ['spool_unknown'] },
    ]);
    expect(heads(twins({ spool: spool('1') }, emptied))).toEqual([
      { tool: 1, reasons: ['no_filament'] },
    ]);
  });

  it('leaves a spool that may run short to the advice', () => {
    const short = filamentReasons(
      twins({ spool: spool('1') }, { spool: spool('2', 5) }),
      mice,
      profiles,
    );
    expect(short.heads).toEqual([]);
    expect(short.short).toEqual([{ tool: 1, slot: 1 }]);
  });

  it('asks nothing of a head the plate does not use', () => {
    const ears = { slots: [slot(0, 0), slot(1, 12)] };
    expect(heads(twins(emptied, { spool: spool('2') }), ears)).toEqual([]);
    expect(heads(twins({ spool: spool('1') }, emptied), ears)).toEqual([
      { tool: 1, reasons: ['no_filament'] },
    ]);
  });

  it('a printer without tool macros keeps one answer, and several tools need a person there', () => {
    const mittens = { spool: spool('1'), tools: [] } as unknown as PrinterView;
    expect(heads(mittens)).toEqual([{ tool: null, reasons: ['several_tools'] }]);
    expect(heads(mittens, { slots: [slot(0, 30, 'p-2')] })).toEqual([
      { tool: null, reasons: ['not_linked'] },
    ]);
  });

  it('a change at a pause goes by the filament the print begins with', () => {
    const pause = { slots: mice.slots.map((one) => ({ ...one, feed: 'pause' as const })) };
    const view = twins({ spool: spool('1') }, emptied);
    expect(filamentReasons(view, pause, profiles).heads).toEqual([]);
    expect([...filamentReasons(view, pause, profiles).spools.keys()]).toEqual([0]);
  });
});

describe('what a start that did not go says', () => {
  const found = [
    { tool: 0, reasons: ['no_filament'] },
    { tool: 1, reasons: ['not_on_list'] },
  ];

  it('the tools stand beside the plain codes, and a printer with one head names none', () => {
    expect(toolReasons(found)).toEqual({ tools: found });
    expect(toolReasons([{ tool: null, reasons: ['spool_unknown'] }])).toEqual({});
  });

  it('a notification keeps the head with its reason', () => {
    expect(notifiedReasons(['no_filament', 'heating', 'not_on_list'], found)).toEqual([
      'no_filament@0',
      'heating',
      'not_on_list@1',
    ]);
    expect(
      notifiedReasons(
        ['not_linked'],
        [
          { tool: 0, reasons: ['not_linked'] },
          { tool: 1, reasons: ['not_linked'] },
        ],
      ),
    ).toEqual(['not_linked@0', 'not_linked@1']);
    expect(notifiedReasons(['heating'], undefined)).toEqual(['heating']);
  });
});

describe('the slot each head begins with (untracked filament per head 10.7)', () => {
  const starts = (view: PrinterView, slots: ReturnType<typeof slot>[]) =>
    headStarts(view, slots).map((one) => [one.tool, one.slot.slot, one.holds.spool?.id]);

  it('is one per tool, and the first slot alone on one filament or with changes at a pause', () => {
    const view = twins({ spool: spool('1') }, { spool: spool('2') });
    const mittens = { spool: spool('1'), tools: [] } as unknown as PrinterView;
    const pause = mice.slots.map((one) => ({ ...one, feed: 'pause' as const }));
    expect(starts(view, mice.slots)).toEqual([
      [0, 0, '1'],
      [1, 1, '2'],
    ]);
    expect(starts(view, [slot(0, 0), slot(1, 12)])).toEqual([[1, 1, '2']]);
    expect(starts(view, pause as never)).toEqual([[0, 0, '1']]);
    expect(starts(mittens, pause as never)).toEqual([[null, 0, '1']]);
  });
});

describe('the spools of a print started at the printer (untracked filament per head 10.9)', () => {
  const ids = (view: PrinterView, slots: ReturnType<typeof slot>[]) =>
    slotsAsLoaded(view, { slots }).map((one) => [one.slot, one.spoolId]);

  it('each slot gets the spool of its head, whichever is active', () => {
    const view = { ...twins({ spool: spool('1') }, { spool: spool('2') }), spool: spool('2') };
    expect(ids(view as never, mice.slots)).toEqual([
      [0, '1'],
      [1, '2'],
    ]);
    expect(ids(view as never, [slot(0, 30)])).toEqual([[0, '1']]);
    expect(ids(twins(list('p-1'), { spool: spool('2') }), mice.slots)).toEqual([
      [0, null],
      [1, '2'],
    ]);
  });

  it('a change at a pause and a printer without tool macros record the loaded spool alone', () => {
    const pause = mice.slots.map((one) => ({ ...one, feed: 'pause' as const }));
    const view = twins({ spool: spool('1') }, { spool: spool('2') });
    expect(ids(view, pause as never)).toEqual([
      [0, '1'],
      [1, null],
    ]);
    const mittens = { spool: spool('1'), tools: [] } as unknown as PrinterView;
    expect(ids(mittens, mice.slots)).toEqual([
      [0, '1'],
      [1, null],
    ]);
  });
});
