import { describe, expect, it } from 'vitest';
import { controlRows, farmStartsNext, REPAIR_DATA, repairRows, stepperRows } from './controls.ts';
import { controlPressOf } from './presses.ts';

const RUN = '00000000-0000-4000-8000-0000000000a1';

describe('the printers whose next print the farm starts itself', () => {
  const printers = [
    { id: 'whiskers', mode: 'auto' as const },
    { id: 'mittens', mode: 'auto' as const },
    { id: 'socks', mode: 'auto' as const },
    { id: 'luna', mode: 'auto' as const },
    { id: 'tiger', mode: 'manual' as const },
    { id: 'oscar', mode: 'out_of_service' as const },
    { id: 'nala', mode: 'auto' as const },
    { id: 'pepper', mode: 'auto' as const },
    { id: 'smokey', mode: 'auto' as const },
  ];
  const decisions = [
    { printerId: 'whiskers', start: { awaitsConfirmation: [] }, nothing: null },
    { printerId: 'mittens', start: null, nothing: { why: 'conditions' } },
    { printerId: 'socks', start: { awaitsConfirmation: ['block' as const] }, nothing: null },
    { printerId: 'luna', start: null, nothing: { why: 'no_plates' } },
    { printerId: 'pepper', start: null, nothing: { why: 'together' } },
    { printerId: 'smokey', start: null, nothing: { why: 'heat' } },
  ];

  it('are those in auto the farm starts now or once the queues allow, or has not decided yet', () => {
    expect([...farmStartsNext('on', printers, decisions)].sort()).toEqual([
      'mittens',
      'nala',
      'pepper',
      'whiskers',
    ]);
  });

  it('are none while auto starts are off', () => {
    expect(farmStartsNext('off', printers, decisions).size).toBe(0);
  });
});

describe('the repair choice in the bots', () => {
  it('stands on its own row under All rejected and Some rejected when a plate is cleared', () => {
    const rows = stepperRows('en', RUN, [], 'clear');
    expect(rows[1]).toEqual([
      { text: 'Repair, all rejected', data: `pb:rp:${RUN}`, icon: 'repair' },
    ]);
    expect(
      stepperRows('en', RUN, [], 'details')
        .flat()
        .map(({ data }) => data),
    ).not.toContain(`pb:rp:${RUN}`);
  });

  it('shows the reasons two per row, Other alone, ticked ones marked, then Done and Back', () => {
    const rows = repairRows('en', RUN, new Set([0]));
    expect(rows.map((row) => row.map(({ text }) => text))).toEqual([
      ['✓ Clogged nozzle', 'Adhesion problem'],
      ['Extruder problem', 'Mechanical problem'],
      ['Heating', 'Sensor or probe'],
      ['Other'],
      ['Done', 'Back'],
    ]);
    expect(rows[4]?.map(({ icon }) => icon)).toEqual(['done', 'back']);
    expect(rows[0]?.[1]?.data).toBe(`pb:rt:${RUN}:1`);
    expect(rows[4]?.map(({ data }) => data)).toEqual([`pb:rd:${RUN}`, `pb:rb:${RUN}`]);
    // Each button's data fits Telegram's 64 bytes.
    for (const { data } of rows.flat())
      expect(new TextEncoder().encode(data).length).toBeLessThan(64);
  });

  it('marks every clearing button with what it does, for the icon a channel draws', () => {
    const control = {
      kind: 'clear' as const,
      id: RUN,
      eventId: 'e1',
      printerName: 'Whiskers',
      repeat: true,
      open: null,
    };
    expect(controlRows('en', control, false)[0]?.map(({ text, icon }) => [text, icon])).toEqual([
      ['Cleared', 'cleared'],
      ['Cleared, repeat', 'repeat'],
      ['Rejects…', 'rejects'],
    ]);
    expect(
      stepperRows('en', RUN, [], 'clear').flatMap((row) => row.map(({ icon }) => icon)),
    ).toEqual(['all_rejected', 'some_rejected', 'repair', 'back']);
  });

  it('reads the repair buttons apart from the clear buttons', () => {
    expect(REPAIR_DATA.exec(`pb:rt:${RUN}:6`)?.slice(1)).toEqual(['t', RUN, '6']);
    expect(REPAIR_DATA.exec(`pb:rd:${RUN}`)?.slice(1)).toEqual(['d', RUN, undefined]);
    expect(controlPressOf(`pb:rp:${RUN}`)).toBeNull();
  });
});

describe('"Same filament loaded?" in the bots (untracked filament design 8.5)', () => {
  it('has one button, Yes, which keeps the list', () => {
    const control = {
      kind: 'same_filament' as const,
      id: 'whiskers',
      eventId: 'e1',
      printerName: 'Whiskers',
      repeat: false,
      open: null,
    };
    expect(controlRows('en', control, false)).toEqual([[{ text: 'Yes', data: 'pb:sk:whiskers' }]]);
    expect(controlRows('uk', control, false)).toEqual([[{ text: 'Так', data: 'pb:sk:whiskers' }]]);
  });
});
