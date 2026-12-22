import { describe, expect, it } from 'vitest';
import { answerOf } from './answer.ts';
import { at, H, input, printer, queue, row } from './fixtures.ts';

describe('an outside scheduler’s answer (rethink spec 11.6f, 11.6g)', () => {
  const whiskers = printer('Whiskers', { queueIds: ['Night'], coolingS: 600 });
  const posts = row('Night', ['Post base'], 1);
  const mice = row('Night', ['Laser mouse x4', 'Laser mouse x2'], 8);
  const night = queue('Night', [posts, mice], {
    ends: 'here',
    schedulerId: 'longest-plate-first',
  });
  const day = queue('Day', [row('Day', ['Feather clips x24'], 24)]);
  const farm = input(at('10:00'), [whiskers], [night, day]);

  it('fills in the queue, the version and the times of a start', () => {
    const answer = answerOf(farm, whiskers, {
      kind: 'start',
      rowId: mice.id,
      plateId: 'Laser mouse x4',
      sentence: 'Whiskers takes the longest mice that end while someone is here.',
    });
    expect(answer).toEqual({
      ok: true,
      decision: expect.objectContaining({
        kind: 'start',
        printerId: 'whiskers',
        queueId: 'Night',
        rowId: mice.id,
        plateId: 'Laser mouse x4',
        versionId: 'Laser mouse x4-v1',
        printAt: at('10:00'),
        endsAt: at('17:00'),
        readyAt: new Date(at('17:00').getTime() + 600_000),
        rule: 'order',
        sentence: 'Whiskers takes the longest mice that end while someone is here.',
      }),
    });
  });

  it('refuses a plate that breaks the queue’s conditions: a 14-hour base at 10:00 in a queue for the day', () => {
    expect(
      answerOf(farm, whiskers, {
        kind: 'start',
        rowId: posts.id,
        plateId: 'Post base',
        sentence: 'Whiskers takes the longest plate.',
      }),
    ).toEqual({ ok: false, reason: 'conditions' });
  });

  it('refuses a row of another queue, an unknown row and a plate the row does not print', () => {
    const start = (rowId: string, plateId: string) =>
      answerOf(farm, whiskers, { kind: 'start', rowId, plateId, sentence: 'Whiskers takes it.' });
    expect(start(day.rows[0]?.id ?? '', 'Feather clips x24')).toEqual({
      ok: false,
      reason: 'wrong_queue',
    });
    expect(start('row-of-nobody', 'Post base')).toEqual({ ok: false, reason: 'row_gone' });
    expect(start(mice.id, 'Post base')).toEqual({ ok: false, reason: 'row_mismatch' });
  });

  it('refuses a plate for another printer profile or with tags the printer lacks', () => {
    const tagged = queue(
      'Night',
      [row('Night', ['Wand handles x8 (Kitten)'], 8), row('Night', ['Wand handles x6'], 6)],
      { schedulerId: 'longest-plate-first' },
    );
    const farmTagged = input(at('10:00'), [whiskers], [tagged], {});
    const [kitten, handles] = tagged.rows;
    expect(
      answerOf(farmTagged, whiskers, {
        kind: 'start',
        rowId: kitten?.id ?? '',
        plateId: 'Wand handles x8 (Kitten)',
        sentence: 'Whiskers takes it.',
      }),
    ).toEqual({ ok: false, reason: 'no_fit' });
    const fussy = printer('Whiskers', { queueIds: ['Night'], takes: () => false });
    expect(
      answerOf(input(at('10:00'), [fussy], [tagged]), fussy, {
        kind: 'start',
        rowId: handles?.id ?? '',
        plateId: 'Wand handles x6',
        sentence: 'Whiskers takes it.',
      }),
    ).toEqual({ ok: false, reason: 'colour' });
  });

  it('waits for a person as the player’s start does, when the filament needs one', () => {
    const pink = printer('Whiskers', {
      queueIds: ['Night'],
      confirms: () => ['filament_not_linked'],
    });
    const night = queue('Night', [row('Night', ['Wand handles x6'], 6)]);
    const answer = answerOf(input(at('10:00'), [pink], [night]), pink, {
      kind: 'start',
      rowId: night.rows[0]?.id ?? '',
      plateId: 'Wand handles x6',
      sentence: 'Whiskers takes it.',
    });
    expect(answer).toMatchObject({
      ok: true,
      decision: { awaitsConfirmation: ['filament_not_linked'] },
    });
  });

  it('turns nothing into a decision of nothing with its sentence', () => {
    expect(
      answerOf(farm, whiskers, { kind: 'nothing', sentence: 'Whiskers waits for night.' }),
    ).toEqual({
      ok: true,
      decision: {
        kind: 'nothing',
        printerId: 'whiskers',
        why: 'empty',
        passedOver: [{ queueId: 'Night', why: 'declined' }],
        sentence: 'Whiskers waits for night.',
      },
    });
  });

  it('keeps the long plate for the night: 14 hours from 20:00 ends after people leave', () => {
    const late = input(
      at('20:00'),
      [whiskers],
      [queue('Night', [posts], { ends: 'away', schedulerId: 'x' })],
    );
    const answer = answerOf(late, whiskers, {
      kind: 'start',
      rowId: posts.id,
      plateId: 'Post base',
      sentence: 'Whiskers takes the base for the night.',
    });
    expect(answer.ok && answer.decision.kind === 'start' && answer.decision.endsAt).toEqual(
      new Date(at('20:00').getTime() + 14 * H * 1000),
    );
  });
});
