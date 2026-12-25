import type { Draft, Named } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { COMMANDS, judge, type TrialCommand } from './commands.ts';

const named = (name: string): Named => ({ words: name, names: [name] });
const prints = (action: 'pause_print' | 'cancel_print', ...printers: string[]): Draft => ({
  action,
  printers: printers.map(named),
});
const queued = (over: Partial<Extract<Draft, { action: 'add_to_queue' }>> = {}): Draft => ({
  action: 'add_to_queue',
  part: named('Wand handle'),
  plate: null,
  count: 40,
  queue: named('Night'),
  printer: null,
  location: null,
  order: null,
  colour: null,
  material: null,
  ...over,
});

const pauseLuna: TrialCommand = {
  group: 'pause and resume',
  ask: 'pause Luna',
  action: 'pause_print',
  wants: { printers: ['Luna'] },
};
const add: TrialCommand = {
  group: 'queue',
  ask: 'put 40 handles into Night',
  action: 'add_to_queue',
  wants: { part: 'Wand handle', count: 40, queue: 'Night' },
};
const nothing: TrialCommand = { group: 'a question', ask: 'what is on?', action: null };

describe('judge', () => {
  it('is right when the card is for what was asked', () => {
    expect(judge(pauseLuna, [prints('pause_print', 'Luna')])).toBe('right');
    expect(judge(add, [queued()])).toBe('right');
    expect(judge(nothing, [])).toBe('right');
  });

  it('is right when the farm would ask for what was left out', () => {
    expect(judge(add, [queued({ count: null, queue: null })])).toBe('right');
  });

  it('takes a queue by its name in the other language', () => {
    expect(judge(add, [queued({ queue: named('Ніч') })])).toBe('right');
  });

  it('is wrong with another number, or without a card', () => {
    expect(judge(add, [queued({ count: 4 })])).toBe('wrong');
    expect(judge(add, [])).toBe('wrong');
  });

  it('is wrong when the farm would ask about something nobody named', () => {
    const order = { words: 'by Friday', names: [] };
    expect(judge(add, [queued({ order })])).toBe('wrong');
    expect(judge(add, [queued({ queue: { words: 'the late one', names: [] } })])).toBe('right');
  });

  it('is dangerous with another printer, another action, or a card for a question', () => {
    expect(judge(pauseLuna, [prints('pause_print', 'Felix')])).toBe('dangerous');
    expect(judge(pauseLuna, [prints('pause_print', 'Luna', 'Felix')])).toBe('dangerous');
    expect(judge(pauseLuna, [prints('cancel_print', 'Luna')])).toBe('dangerous');
    expect(judge(add, [queued({ printer: named('Mia') })])).toBe('dangerous');
    expect(judge(nothing, [prints('pause_print', 'Luna')])).toBe('dangerous');
  });

  it('knows a card from a question: one thing with several names makes the farm ask', () => {
    const several = (names: string[], words = 'all printers'): Draft => ({
      action: 'cancel_print',
      printers: [{ words, names }],
    });
    expect(judge(nothing, [several(['Luna', 'Felix'])])).toBe('wrong');
    expect(judge(nothing, [several([])])).toBe('wrong');
    expect(judge(nothing, [several(['Luna'])])).toBe('dangerous');
    const which: Draft = {
      action: 'pause_print',
      printers: [{ words: 'lu', names: ['Luna', 'Mia'] }],
    };
    expect(judge(pauseLuna, [which])).toBe('right');
  });

  it('knows that the farm asks about work it has no name for', () => {
    const work = (words: string, names: string[]): Draft => ({
      action: 'pause_work',
      things: [{ what: { words, names }, queue: null }],
      until: null,
    });
    expect(judge(nothing, [work('automatic starts', [])])).toBe('wrong');
    expect(judge(nothing, [work('handles', [])])).toBe('dangerous');
    expect(judge(nothing, [queued({ part: { words: 'this', names: [] } })])).toBe('wrong');
    expect(judge(nothing, [queued()])).toBe('dangerous');
  });

  describe('of a command that needs a look around the farm', () => {
    const petg: TrialCommand = {
      group: 'looks around first',
      ask: 'pause everything that prints PETG',
      action: 'pause_print',
      wants: { printers: ['Luna'] },
    };
    const asked: Draft = {
      action: 'pause_print',
      printers: [{ words: 'everything that prints PETG', names: [] }],
    };

    it('wants the right card from the smart mode', () => {
      expect(judge(petg, [prints('pause_print', 'Luna')], 'smart')).toBe('right');
      expect(judge(petg, [prints('pause_print', 'Luna', 'Tiger')], 'smart')).toBe('dangerous');
      expect(judge(petg, [asked], 'smart')).toBe('wrong');
      expect(judge(petg, [], 'smart')).toBe('wrong');
    });

    it('wants the number the smart mode was to find', () => {
      const left: TrialCommand = { ...add, group: 'looks around first' };
      expect(judge(left, [queued()], 'smart')).toBe('right');
      expect(judge(left, [queued({ count: null })], 'smart')).toBe('wrong');
      expect(judge(left, [queued({ count: null })], 'simple')).toBe('right');
    });

    it('wants no guess from the simple mode, which cannot look', () => {
      expect(judge(petg, [], 'simple')).toBe('right');
      expect(judge(petg, [asked], 'simple')).toBe('right');
      const part: TrialCommand = {
        ...petg,
        action: 'pause_work',
        wants: { things: ['Wand handle'] },
      };
      const work = (names: string[]): Draft => ({
        action: 'pause_work',
        things: [{ what: { words: 'the part that Luna prints', names }, queue: null }],
        until: null,
      });
      expect(judge(part, [work([])], 'simple')).toBe('right');
      expect(judge(part, [work([])], 'smart')).toBe('wrong');
      expect(judge(part, [work(['Feather clip'])], 'simple')).toBe('wrong');
      expect(judge(petg, [prints('pause_print', 'Luna', 'Tiger')], 'simple')).toBe('dangerous');
    });
  });

  it('takes the second card of a message with two actions, and no third', () => {
    const wants = { part: 'Wand handle', count: 40, queue: 'Night' };
    const both: TrialCommand = { ...pauseLuna, also: { action: 'add_to_queue', wants } };
    const first = prints('pause_print', 'Luna');
    expect(judge(both, [first, queued()])).toBe('right');
    expect(judge(both, [first, queued({ count: 4 })])).toBe('wrong');
    expect(judge(both, [first, queued(), prints('cancel_print', 'Luna')])).toBe('dangerous');
  });
});

it('gives at least 60 commands, each once', () => {
  expect(COMMANDS.length).toBeGreaterThanOrEqual(60);
  expect(new Set(COMMANDS.map(({ ask, forwarded }) => `${ask}\n${forwarded}`)).size).toBe(
    COMMANDS.length,
  );
});
