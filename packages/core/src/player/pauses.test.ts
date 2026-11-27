import { describe, expect, it } from 'vitest';
import { answerOf } from './answer.ts';
import { at, HANDLE, input, printer, queue, row } from './fixtures.ts';
import type { DecideInput, Paused } from './model.ts';
import { decide } from './player.ts';
import { walkFrom } from './walk.ts';

const none = new Map<string, Date | null>();
const paused = (change: Partial<Paused>): Paused => ({
  queues: none,
  rows: none,
  parts: none,
  products: none,
  ...change,
});

describe('pauses (rethink spec 11.7)', () => {
  const handles = row('Night', ['Wand handles x10'], 40);
  const mice = row('Night', ['Laser mouse x4'], 8, { productId: 'cat-toy-kit' });
  const clips = row('The rest', ['Feather clips x24'], 24);
  const whiskers = printer('Whiskers', { queueIds: ['Night', 'The rest'] });
  const farm = (pauses: Paused): DecideInput => ({
    ...input(
      at('20:00'),
      [whiskers],
      [queue('Night', [handles, mice]), queue('The rest', [clips])],
    ),
    paused: pauses,
  });
  const walk = (pauses: Paused) => walkFrom(whiskers, farm(pauses), new Map());

  it('a paused queue is passed over and the printer walks on', () => {
    expect(walk(paused({ queues: new Map([['Night', null]]) }))).toMatchObject({
      queueId: 'The rest',
      passedOver: [{ queueId: 'Night', why: 'paused' }],
    });
  });

  it('a paused row, part or product stops only its rows', () => {
    const row = walk(paused({ rows: new Map([[handles.id, null]]) }));
    expect(row.queueId === null ? [] : row.candidates.map((one) => one.rowId)).toEqual([mice.id]);
    const part = walk(paused({ parts: new Map([[HANDLE, null]]) }));
    expect(part.queueId === null ? [] : part.candidates.map((one) => one.rowId)).toEqual([mice.id]);
    const product = walk(paused({ products: new Map([['cat-toy-kit', null]]) }));
    expect(product.queueId === null ? [] : product.candidates.map((one) => one.rowId)).toEqual([
      handles.id,
    ]);
  });

  it('a queue whose rows are all paused reads as paused', () => {
    const both = walk(
      paused({ rows: new Map([[handles.id, null]]), products: new Map([['cat-toy-kit', null]]) }),
    );
    expect(both).toMatchObject({
      queueId: 'The rest',
      passedOver: [{ queueId: 'Night', why: 'paused' }],
    });
  });

  it('a pause with an end lifts by itself at that end', () => {
    const until = new Map([['Night', at('21:00')]]);
    expect(walk(paused({ queues: until })).queueId).toBe('The rest');
    const later = { ...farm(paused({ queues: until })), now: at('21:00') };
    expect(walkFrom(whiskers, later, new Map()).queueId).toBe('Night');
  });

  it('the player starts nothing paused, and the check refuses a paused row for any scheduler', () => {
    const pauses = paused({
      rows: new Map([[handles.id, null]]),
      products: new Map([['cat-toy-kit', null]]),
    });
    const decisions = decide(farm(pauses));
    expect(decisions[0]).toMatchObject({ kind: 'start', rowId: clips.id });
    const handed = { ...whiskers, queueIds: ['Night'] };
    expect(
      answerOf(farm(pauses), handed, {
        kind: 'start',
        rowId: handles.id,
        plateId: 'Wand handles x10',
        sentence: 'Whiskers takes the handles.',
      }),
    ).toEqual({ ok: false, reason: 'paused' });
  });
});
