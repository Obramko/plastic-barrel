import type { LoggedDecision } from '@plastic-barrel/core';
import { type Database, SchedulerDecisionLogRepository } from '@plastic-barrel/db';
import type { Kysely } from 'kysely';
import type { Names, RealStart } from './compare.ts';

/** What the report reads from a farm's database. */
export interface ShadowData {
  starts: RealStart[];
  entries: LoggedDecision[];
  names: Names;
}

/**
 * The real starts from `from` to `to` (print runs by when they opened), every logged decision
 * before `to` of the printers they ran on, and the names of the plates, orders and people.
 */
export async function readShadow(
  db: Kysely<Database>,
  range: { from: Date; to: Date },
): Promise<ShadowData> {
  const runs = await db
    .selectFrom('print_runs')
    .leftJoin('plate_versions', 'plate_versions.id', 'print_runs.version_id')
    .select([
      'print_runs.id',
      'print_runs.printer_id',
      'print_runs.printer_name',
      'print_runs.created_at',
      'print_runs.source',
      'print_runs.started_by',
      'print_runs.version_id',
      'plate_versions.plate_id',
    ])
    .where('print_runs.printer_id', 'is not', null)
    .where('print_runs.created_at', '>=', range.from)
    .where('print_runs.created_at', '<', range.to)
    .orderBy('print_runs.created_at')
    .execute();
  const starts: RealStart[] = runs.map((run) => ({
    runId: run.id,
    printerId: run.printer_id as string,
    printerName: run.printer_name,
    at: run.created_at,
    source: run.source,
    startedBy: run.started_by,
    plateId: run.plate_id,
    versionId: run.version_id,
  }));
  const printerIds = new Set(starts.map((start) => start.printerId));
  const log = new SchedulerDecisionLogRepository(db);
  const entries = (await log.list({ to: range.to, limit: Number.MAX_SAFE_INTEGER })).filter(
    (entry) => printerIds.has(entry.printerId),
  );
  const plateIds = [
    ...new Set(
      [...starts.map((s) => s.plateId), ...entries.map((e) => e.plateId)].filter(
        (id): id is string => id !== null,
      ),
    ),
  ];
  const orderIds = [
    ...new Set(entries.map((e) => e.orderId).filter((id): id is string => id !== null)),
  ];
  const userIds = [
    ...new Set(starts.map((s) => s.startedBy).filter((id): id is string => id !== null)),
  ];
  const named = async (table: 'plates' | 'orders', ids: string[]): Promise<Map<string, string>> =>
    ids.length === 0
      ? new Map()
      : new Map(
          (await db.selectFrom(table).select(['id', 'name']).where('id', 'in', ids).execute()).map(
            (row) => [row.id, row.name],
          ),
        );
  const users =
    userIds.length === 0
      ? new Map<string, string>()
      : new Map(
          (
            await db
              .selectFrom('users')
              .select(['id', 'username'])
              .where('id', 'in', userIds)
              .execute()
          ).map((row) => [row.id, row.username]),
        );
  return {
    starts,
    entries,
    names: {
      plates: await named('plates', plateIds),
      orders: await named('orders', orderIds),
      users,
    },
  };
}
