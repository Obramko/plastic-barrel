import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

export interface NotificationRecord {
  id: string;
  kind: string;
  printerId: string | null;
  printerName: string;
  createdAt: Date;
  readAt: Date | null;
}

export class NotificationRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async add(input: Omit<NotificationRecord, 'id' | 'readAt'>): Promise<NotificationRecord> {
    const row = await this.#db
      .insertInto('notifications')
      .values({
        kind: input.kind,
        printer_id: input.printerId,
        printer_name: input.printerName,
        created_at: input.createdAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRecord(row);
  }

  async list(options: { limit: number; unreadOnly: boolean }): Promise<NotificationRecord[]> {
    let query = this.#db
      .selectFrom('notifications')
      .selectAll()
      .orderBy('created_at', 'desc')
      .limit(options.limit);
    if (options.unreadOnly) query = query.where('read_at', 'is', null);
    return (await query.execute()).map(toRecord);
  }

  async markRead(ids: string[], now: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.#db
      .updateTable('notifications')
      .set({ read_at: now })
      .where('id', 'in', ids)
      .execute();
  }
}

function toRecord(row: {
  id: string;
  kind: string;
  printer_id: string | null;
  printer_name: string;
  created_at: Date;
  read_at: Date | null;
}): NotificationRecord {
  return {
    id: row.id,
    kind: row.kind,
    printerId: row.printer_id,
    printerName: row.printer_name,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}
