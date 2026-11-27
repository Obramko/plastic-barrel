import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { LocationRepository } from './locations.ts';
import { ShiftEndQuestionRepository } from './shift-end-questions.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let questions: ShiftEndQuestionRepository;
let farm: string;
let ann: string;

beforeAll(async () => {
  test = await createTestDatabase();
  questions = new ShiftEndQuestionRepository(test.db);
  farm = (await new LocationRepository(test.db).default()).id;
  ann = (await new AccountRepository(test.db, () => []).createUser('ann', 'hash', [])).id;
});

afterAll(async () => {
  await test?.drop();
});

const at = (time: string) => new Date(`2026-11-06T${time}Z`);

describe('ShiftEndQuestionRepository (shift-end spec 11.2)', () => {
  it('keeps one question per person, location and day, from when it was first shown', async () => {
    const shown = await questions.shown(
      { userId: ann, locationId: farm, day: '2026-11-06' },
      at('08:00:00'),
    );
    const again = await questions.shown(
      { userId: ann, locationId: farm, day: '2026-11-06' },
      at('09:00:00'),
    );
    expect(again).toEqual(shown);
    expect(shown).toMatchObject({
      userId: ann,
      locationId: farm,
      day: '2026-11-06',
      shownAt: at('08:00:00'),
      askedAt: null,
      asks: 0,
      answer: null,
    });
    expect(shown).not.toHaveProperty('waitsUntil');
    expect(shown).not.toHaveProperty('outcome');
    expect(await questions.from('2026-11-06')).toEqual([shown]);
    expect(await questions.from('2026-11-07')).toEqual([]);
  });

  it('counts the asks', async () => {
    const day = '2026-11-07';
    const question = await questions.shown({ userId: ann, locationId: farm, day }, at('08:00:00'));
    await questions.asked(question.id, at('14:00:00'));
    expect((await questions.from(day))[0]).toMatchObject({ asks: 1 });
    await questions.asked(question.id, at('15:00:00'));
    expect((await questions.from(day))[0]).toMatchObject({ askedAt: at('15:00:00'), asks: 2 });
  });

  it('records an answer with where it came from', async () => {
    const day = '2026-11-08';
    const question = await questions.shown({ userId: ann, locationId: farm, day }, at('08:00:00'));
    await questions.asked(question.id, at('14:00:00'));
    await questions.answered(question.id, {
      answer: 'time',
      at: at('14:05:00'),
      via: 'bot',
      until: at('18:20:00'),
    });
    expect((await questions.from(day))[0]).toMatchObject({
      answer: 'time',
      answeredAt: at('14:05:00'),
      answeredVia: 'bot',
      answeredUntil: at('18:20:00'),
    });
  });
});
