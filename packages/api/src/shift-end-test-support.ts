import type { ShiftEndQuestion } from '@plastic-barrel/db';

/** The questions until when, kept in memory as `ShiftEndQuestionRepository` keeps them, for tests. */
export class MemoryQuestions {
  readonly rows: ShiftEndQuestion[] = [];
  async from(day: string) {
    return this.rows.filter((row) => row.day >= day).map((row) => ({ ...row }));
  }
  async shown(key: { userId: string; locationId: string; day: string }, shownAt: Date) {
    let row = this.rows.find(
      (r) => r.userId === key.userId && r.locationId === key.locationId && r.day === key.day,
    );
    if (row === undefined) {
      row = {
        id: `q${this.rows.length + 1}`,
        ...key,
        shownAt,
        askedAt: null,
        asks: 0,
        waitsUntil: null,
        answer: null,
        answeredAt: null,
        answeredVia: null,
        answeredUntil: null,
        outcome: null,
      };
      this.rows.push(row);
    }
    return { ...row };
  }
  #row(id: string) {
    const row = this.rows.find((r) => r.id === id);
    if (row === undefined) throw new Error(`no row ${id}`);
    return row;
  }
  async asked(id: string, when: Date, waitsUntil: Date | null) {
    Object.assign(this.#row(id), {
      askedAt: when,
      asks: this.#row(id).asks + 1,
      waitsUntil,
      outcome: null,
    });
  }
  async answered(
    id: string,
    answer: {
      answer: ShiftEndQuestion['answer'];
      at: Date;
      via: 'web' | 'bot';
      until: Date | null;
    },
  ) {
    Object.assign(this.#row(id), {
      answer: answer.answer,
      answeredAt: answer.at,
      answeredVia: answer.via,
      answeredUntil: answer.until,
      waitsUntil: null,
    });
  }
}
