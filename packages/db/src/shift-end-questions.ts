import { type Kysely, type Selectable, sql } from 'kysely';
import type { Database, ShiftEndQuestionsTable } from './database.ts';

/** How a person answered the question until when (shift-end spec 7). */
export type ShiftEndAnswer = 'time' | 'unknown' | 'stop_today';

/** The question of one person, location and local day (shift-end spec 11.2). */
export interface ShiftEndQuestion {
  id: string;
  userId: string;
  locationId: string;
  /** The local date, "YYYY-MM-DD". */
  day: string;
  shownAt: Date;
  askedAt: Date | null;
  asks: number;
  answer: ShiftEndAnswer | null;
  answeredAt: Date | null;
  answeredVia: 'web' | 'bot' | null;
  answeredUntil: Date | null;
}

type Row = Omit<Selectable<ShiftEndQuestionsTable>, 'day'> & { day: string };

function toQuestion(row: Row): ShiftEndQuestion {
  return {
    id: row.id,
    userId: row.user_id,
    locationId: row.location_id,
    day: row.day,
    shownAt: row.shown_at,
    askedAt: row.asked_at,
    asks: row.asks,
    answer: row.answer as ShiftEndAnswer | null,
    answeredAt: row.answered_at,
    answeredVia: row.answered_via as 'web' | 'bot' | null,
    answeredUntil: row.answered_until,
  };
}

/** The questions until when a person on site stays (shift-end spec 11.2). */
export class ShiftEndQuestionRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  #select() {
    return this.#db
      .selectFrom('shift_end_questions')
      .select([
        'id',
        'user_id',
        'location_id',
        sql<string>`to_char(day, 'YYYY-MM-DD')`.as('day'),
        'shown_at',
        'asked_at',
        'asks',
        'answer',
        'answered_at',
        'answered_via',
        'answered_until',
      ]);
  }

  /** The questions of `day` ("YYYY-MM-DD") and later. */
  async from(day: string): Promise<ShiftEndQuestion[]> {
    const rows = await this.#select().where('day', '>=', day).orderBy('shown_at').execute();
    return rows.map(toQuestion);
  }

  /** The question of the person's day, made when it is first shown at `at`. */
  async shown(
    key: { userId: string; locationId: string; day: string },
    at: Date,
  ): Promise<ShiftEndQuestion> {
    await this.#db
      .insertInto('shift_end_questions')
      .values({ user_id: key.userId, location_id: key.locationId, day: key.day, shown_at: at })
      .onConflict((oc) => oc.columns(['user_id', 'location_id', 'day']).doNothing())
      .execute();
    const row = await this.#select()
      .where('user_id', '=', key.userId)
      .where('location_id', '=', key.locationId)
      .where('day', '=', key.day)
      .executeTakeFirstOrThrow();
    return toQuestion(row);
  }

  /** A chat asked at `at`. */
  async asked(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('shift_end_questions')
      .set((eb) => ({ asked_at: at, asks: eb('asks', '+', 1) }))
      .where('id', '=', id)
      .execute();
  }

  /** The person answered. */
  async answered(
    id: string,
    answer: { answer: ShiftEndAnswer; at: Date; via: 'web' | 'bot'; until: Date | null },
  ): Promise<void> {
    await this.#db
      .updateTable('shift_end_questions')
      .set({
        answer: answer.answer,
        answered_at: answer.at,
        answered_via: answer.via,
        answered_until: answer.until,
      })
      .where('id', '=', id)
      .execute();
  }
}
