import { describe, expect, it } from 'vitest';
import { ACTIONS, isActionName } from './actions.ts';
import { readDraft, THINGS_MAX } from './draft.ts';

const tiger = { words: 'tiger', names: ['Tiger'] };

describe('ACTIONS', () => {
  it('describes every action and its input to a model', () => {
    expect(ACTIONS.map(({ name }) => name)).toEqual([
      'add_to_queue',
      'pause_print',
      'resume_print',
      'cancel_print',
      'pause_work',
      'resume_work',
      'set_parts_made',
      'set_spool',
      'load_filament',
      'unload_filament',
    ]);
    for (const action of ACTIONS) {
      expect(action.description).not.toBe('');
      expect(action.input).toMatchObject({ type: 'object', additionalProperties: false });
    }
    expect(isActionName('pause_print')).toBe(true);
    expect(isActionName('delete_farm')).toBe(false);
  });
});

describe('readDraft', () => {
  it('reads printers, with a bare name as the words', () => {
    expect(readDraft('pause_print', { printers: [tiger, 'Luna'], why: 'x' })).toEqual({
      action: 'pause_print',
      printers: [tiger, { words: 'Luna', names: [] }],
    });
  });

  it('refuses a print action without a printer or with too many', () => {
    expect(readDraft('pause_print', { printers: [] })).toBeNull();
    expect(readDraft('pause_print', {})).toBeNull();
    const many = Array.from({ length: THINGS_MAX + 1 }, () => tiger);
    expect(readDraft('pause_print', { printers: many })).toBeNull();
  });

  it('reads a row for a queue and leaves out what was not named', () => {
    const part = { words: 'handles', names: ['Handle'] };
    expect(readDraft('add_to_queue', { part, count: '30', queue: null })).toEqual({
      action: 'add_to_queue',
      part,
      plate: null,
      count: 30,
      queue: null,
      printer: null,
      location: null,
      order: null,
      colour: null,
      material: null,
    });
    expect(readDraft('add_to_queue', { count: 30 })).toBeNull();
  });

  it.each([0, -3, 1.5, 'many', 1_000_001, true])('refuses the count %s', (count) => {
    expect(readDraft('add_to_queue', { part: tiger, count })).toBeNull();
  });

  it('reads the spool that is on a head now, by its filament or its number', () => {
    const filament = { words: 'galaxy red', names: ['Galaxy Red'] };
    expect(readDraft('set_spool', { printer: tiger, tool: 0, filament })).toEqual({
      action: 'set_spool',
      printer: tiger,
      tool: 0,
      filament,
      spool: null,
    });
    expect(readDraft('set_spool', { spool: '41', tool: 'T1' })).toEqual({
      action: 'set_spool',
      printer: null,
      tool: 1,
      filament: null,
      spool: 41,
    });
    expect(readDraft('set_spool', { printer: tiger, tool: 'left' })).toBeNull();
    expect(readDraft('set_spool', { printer: tiger, spool: 0 })).toBeNull();
  });

  it.each(['load_filament', 'unload_filament'] as const)('reads where to %s', (action) => {
    expect(readDraft(action, { printer: 'Tiger', tool: 1 })).toEqual({
      action,
      printer: { words: 'Tiger', names: [] },
      tool: 1,
    });
    expect(readDraft(action, {})).toEqual({ action, printer: null, tool: null });
  });

  it('reads what work to pause and until when', () => {
    const what = { words: 'handles', names: ['Handle'] };
    const queue = { words: 'night', names: ['Night'] };
    expect(readDraft('pause_work', { things: [{ what, queue }], until: '2026-12-28' })).toEqual({
      action: 'pause_work',
      things: [{ what, queue }],
      until: '2026-12-28',
    });
    expect(readDraft('pause_work', { things: [{ what }], until: '2026-12-28T09:30' })).toEqual({
      action: 'pause_work',
      things: [{ what, queue: null }],
      until: '2026-12-28T09:30',
    });
    expect(readDraft('pause_work', { things: [{ what }], until: 'Monday' })).toBeNull();
    expect(readDraft('pause_work', { things: [{ what }], until: '2026-02-30' })).toBeNull();
    expect(readDraft('resume_work', { things: [{ what }], until: '2026-12-28' })).toEqual({
      action: 'resume_work',
      things: [{ what, queue: null }],
    });
  });

  it('takes a queue named twice once', () => {
    const what = { words: 'the night queue', names: ['Night', 'Ніч'] };
    const queue = { words: 'night', names: ['Night'] };
    expect(readDraft('pause_work', { things: [{ what, queue }] })).toEqual({
      action: 'pause_work',
      things: [{ what, queue: null }],
      until: null,
    });
  });

  it('reads a counted number, a total unless it says more', () => {
    const part = { words: 'handles', names: [] };
    expect(readDraft('set_parts_made', { part, count: 0 })).toEqual({
      action: 'set_parts_made',
      part,
      count: 0,
      mode: 'set',
      order: null,
    });
    expect(readDraft('set_parts_made', { part, count: 37, mode: 'add' })).toMatchObject({
      mode: 'add',
    });
    expect(readDraft('set_parts_made', { part })).toBeNull();
  });

  it('refuses what is not an object, and cuts long words', () => {
    expect(readDraft('pause_print', 'Tiger')).toBeNull();
    expect(readDraft('pause_print', null)).toBeNull();
    const draft = readDraft('pause_print', { printers: ['x'.repeat(1000)] });
    expect(draft).toMatchObject({ printers: [{ words: 'x'.repeat(200) }] });
  });
});
