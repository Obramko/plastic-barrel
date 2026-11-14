import type { Allocation, Reservation, ReservationStore } from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { Database, SchedulerReservationsTable } from './database.ts';

/** The scheduler's reservations (scheduler spec 3.5): at most one per printer. */
export class ReservationRepository implements ReservationStore {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<Reservation[]> {
    const rows = await this.#db
      .selectFrom('scheduler_reservations')
      .selectAll()
      .orderBy('heat_at')
      .orderBy('printer_id')
      .execute();
    return rows.map(toReservation);
  }

  async save(reservation: Reservation): Promise<void> {
    const values = {
      plate_id: reservation.plateId,
      plate_version_id: reservation.versionId,
      order_id: reservation.orderId,
      allocation: JSON.stringify(reservation.allocation),
      heat_at: reservation.heatAt,
      print_at: reservation.printAt,
      ends_at: reservation.endsAt,
      awaits_confirmation: reservation.awaitsConfirmation,
      confirmed_at: reservation.confirmedAt,
      confirmed_by_id: reservation.confirmedById,
      confirmed_by_name: reservation.confirmedBy,
      frozen: reservation.frozen,
      preheat_sent_at: reservation.preheatSentAt,
      decision: JSON.stringify(reservation.decision),
      created_at: reservation.createdAt,
    };
    await this.#db
      .insertInto('scheduler_reservations')
      .values({ printer_id: reservation.printerId, ...values })
      .onConflict((oc) => oc.column('printer_id').doUpdateSet(values))
      .execute();
  }

  async remove(printerId: string): Promise<void> {
    await this.#db
      .deleteFrom('scheduler_reservations')
      .where('printer_id', '=', printerId)
      .execute();
  }

  async markPreheatSent(printerId: string, at: Date): Promise<Reservation | null> {
    const row = await this.#db
      .updateTable('scheduler_reservations')
      .set({ preheat_sent_at: at })
      .where('printer_id', '=', printerId)
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : toReservation(row);
  }

  async markConfirmed(
    printerId: string,
    at: Date,
    by: { userId: string; username: string } | null,
  ): Promise<Reservation | null> {
    const row = await this.#db
      .updateTable('scheduler_reservations')
      .set({
        confirmed_at: at,
        confirmed_by_id: by?.userId ?? null,
        confirmed_by_name: by?.username ?? null,
        frozen: true,
      })
      .where('printer_id', '=', printerId)
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : toReservation(row);
  }
}

function toReservation(row: Selectable<SchedulerReservationsTable>): Reservation {
  return {
    printerId: row.printer_id,
    plateId: row.plate_id,
    versionId: row.plate_version_id,
    orderId: row.order_id,
    allocation: row.allocation as Allocation,
    heatAt: row.heat_at,
    printAt: row.print_at,
    endsAt: row.ends_at,
    awaitsConfirmation: row.awaits_confirmation,
    confirmedAt: row.confirmed_at,
    confirmedById: row.confirmed_by_id,
    confirmedBy: row.confirmed_by_name,
    frozen: row.frozen,
    preheatSentAt: row.preheat_sent_at,
    decision: row.decision as Record<string, unknown>,
    createdAt: row.created_at,
  };
}
