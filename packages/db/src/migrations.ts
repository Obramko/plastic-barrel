import { randomUUID } from 'node:crypto';
import { type Kysely, sql } from 'kysely';
import { type Migration, Migrator } from 'kysely/migration';
import type { Database } from './database.ts';
import * as m0001 from './migrations/0001-printers.ts';
import * as m0002 from './migrations/0002-accounts.ts';
import * as m0003 from './migrations/0003-channel-links.ts';
import * as m0004 from './migrations/0004-settings.ts';
import type { MigrationWarn } from './migrations/0005-places.ts';
import * as m0005 from './migrations/0005-places.ts';
import * as m0006 from './migrations/0006-channel-chat-kind.ts';
import * as m0007 from './migrations/0007-notification-reason.ts';
import * as m0008 from './migrations/0008-notification-reads.ts';
import * as m0009 from './migrations/0009-notifications-manage.ts';
import * as m0010 from './migrations/0010-printer-models.ts';
import * as m0011 from './migrations/0011-channel-bots.ts';
import * as m0012 from './migrations/0012-clearing-holds.ts';
import * as m0013 from './migrations/0013-notification-hold.ts';
import * as m0014 from './migrations/0014-printer-log.ts';
import * as m0015 from './migrations/0015-notification-descriptions.ts';
import * as m0016 from './migrations/0016-on-my-way.ts';
import * as m0017 from './migrations/0017-print-finished-at.ts';
import * as m0018 from './migrations/0018-config-backups.ts';
import * as m0019 from './migrations/0019-on-my-way-checks.ts';
import * as m0020 from './migrations/0020-hidden-temperature-series.ts';
import * as m0021 from './migrations/0021-hidden-cameras.ts';
import * as m0022 from './migrations/0022-setting-values.ts';
import * as m0023 from './migrations/0023-bed-measurements.ts';
import * as m0024 from './migrations/0024-notification-bed.ts';
import * as m0025 from './migrations/0025-profile-setting-values.ts';
import * as m0026 from './migrations/0026-builtin-roles.ts';
import * as m0027 from './migrations/0027-stored-files.ts';
import * as m0028 from './migrations/0028-config-files.ts';
import * as m0029 from './migrations/0029-image-files.ts';
import * as m0030 from './migrations/0030-locations.ts';
import * as m0031 from './migrations/0031-setting-levels.ts';
import * as m0032 from './migrations/0032-on-my-way-location.ts';
import * as m0033 from './migrations/0033-schedules.ts';
import * as m0034 from './migrations/0034-print-blocks.ts';
import * as m0035 from './migrations/0035-power-sources.ts';
import * as m0036 from './migrations/0036-notification-recipients.ts';
import * as m0037 from './migrations/0037-manual-filament.ts';
import * as m0038 from './migrations/0038-hold-announce.ts';
import * as m0039 from './migrations/0039-spoolman-spool.ts';
import * as m0040 from './migrations/0040-needs-check-sight.ts';
import * as m0041 from './migrations/0041-lights.ts';
import * as m0042 from './migrations/0042-printer-archive.ts';
import * as m0043 from './migrations/0043-archive-permissions.ts';
import * as m0044 from './migrations/0044-notification-group.ts';
import * as m0045 from './migrations/0045-notification-closing.ts';
import * as m0046 from './migrations/0046-catalog.ts';
import * as m0047 from './migrations/0047-external-services.ts';
import * as m0048 from './migrations/0048-colours.ts';
import * as m0049 from './migrations/0049-plates.ts';
import * as m0050 from './migrations/0050-orders.ts';
import * as m0051 from './migrations/0051-stock.ts';
import * as m0052 from './migrations/0052-spoolman-login.ts';
import * as m0053 from './migrations/0053-batch-numbers.ts';
import * as m0054 from './migrations/0054-power-chain.ts';
import * as m0055 from './migrations/0055-start-cost-setting.ts';
import * as m0056 from './migrations/0056-preheat-timeout-reason.ts';
import * as m0057 from './migrations/0057-plate-uploads.ts';
import * as m0058 from './migrations/0058-notification-upload.ts';
import * as m0059 from './migrations/0059-slicer-endpoints.ts';
import * as m0060 from './migrations/0060-printer-files.ts';
import * as m0061 from './migrations/0061-print-runs.ts';
import * as m0062 from './migrations/0062-shared-files-folder.ts';
import * as m0063 from './migrations/0063-distributions.ts';
import * as m0064 from './migrations/0064-private-chats.ts';
import * as m0065 from './migrations/0065-pause.ts';
import * as m0066 from './migrations/0066-file-compression.ts';
import * as m0067 from './migrations/0067-run-filament-changes.ts';
import * as m0068 from './migrations/0068-version-files-deleted.ts';
import * as m0069 from './migrations/0069-queue-serving.ts';
import * as m0070 from './migrations/0070-run-outcome.ts';
import * as m0071 from './migrations/0071-run-rejects-description.ts';
import * as m0072 from './migrations/0072-notification-details-entered.ts';
import * as m0073 from './migrations/0073-queue-customer-set-null.ts';
import * as m0074 from './migrations/0074-run-rejects-untaken.ts';
import * as m0075 from './migrations/0075-service-files.ts';
import * as m0076 from './migrations/0076-bound-printer-files.ts';
import * as m0077 from './migrations/0077-service-file-repair.ts';
import * as m0078 from './migrations/0078-shift-notices.ts';
import * as m0079 from './migrations/0079-view-permissions.ts';
import * as m0080 from './migrations/0080-merge-stock-lots.ts';
import * as m0081 from './migrations/0081-notification-upload-decided.ts';
import * as m0082 from './migrations/0082-homing-failed-reason.ts';
import * as m0083 from './migrations/0083-printer-last-job-file.ts';
import * as m0084 from './migrations/0084-filament-density-corrections.ts';
import * as m0085 from './migrations/0085-print-run-printed-time.ts';
import * as m0086 from './migrations/0086-printer-spool-history.ts';
import * as m0087 from './migrations/0087-schedule-breaks.ts';
import * as m0088 from './migrations/0088-hassle-and-free-time.ts';
import * as m0089 from './migrations/0089-print-run-filament-curve.ts';
import * as m0090 from './migrations/0090-scheduler-reservations.ts';
import * as m0091 from './migrations/0091-scheduler-decision-log.ts';
import * as m0092 from './migrations/0092-pause-file-and-print-time.ts';
import * as m0093 from './migrations/0093-personal-slicer-addresses.ts';
import * as m0094 from './migrations/0094-scheduler-person-picks.ts';
import * as m0095 from './migrations/0095-version-nozzle.ts';
import * as m0096 from './migrations/0096-run-nozzle-targets.ts';
import * as m0097 from './migrations/0097-heater-actions.ts';
import * as m0098 from './migrations/0098-action-via.ts';
import * as m0099 from './migrations/0099-channel-record.ts';
import * as m0100 from './migrations/0100-shift-end-questions.ts';
import * as m0101 from './migrations/0101-light-log-message.ts';
import * as m0102 from './migrations/0102-kiosks.ts';
import * as m0103 from './migrations/0103-plate-version-settings.ts';
import * as m0104 from './migrations/0104-plate-version-projects.ts';
import * as m0105 from './migrations/0105-presence-set-by.ts';
import * as m0106 from './migrations/0106-notification-block.ts';
import * as m0107 from './migrations/0107-printer-manual-by-control.ts';
import * as m0108 from './migrations/0108-printer-log-actor.ts';
import * as m0109 from './migrations/0109-exception-other-hours.ts';
import * as m0110 from './migrations/0110-printer-job-history.ts';
import * as m0111 from './migrations/0111-quiet-hours.ts';
import * as m0112 from './migrations/0112-slicer-plate-links.ts';
import * as m0113 from './migrations/0113-spool-history-by-hand.ts';
import * as m0114 from './migrations/0114-schedule-free-hours.ts';
import * as m0115 from './migrations/0115-one-off-files.ts';
import * as m0116 from './migrations/0116-scheduler-mode-changes.ts';
import * as m0117 from './migrations/0117-google-identities.ts';
import * as m0118 from './migrations/0118-channel-link-switches.ts';
import * as m0119 from './migrations/0119-stock-counted.ts';
import * as m0120 from './migrations/0120-notification-shelf.ts';
import * as m0121 from './migrations/0121-on-my-way-kind.ts';
import * as m0122 from './migrations/0122-stock-counted-scope.ts';
import * as m0123 from './migrations/0123-farewell-message.ts';
import * as m0124 from './migrations/0124-remove-old-scheduler.ts';
import * as m0125 from './migrations/0125-remove-stock.ts';
import * as m0126 from './migrations/0126-queues-and-rows.ts';
import * as m0127 from './migrations/0127-player.ts';
import * as m0128 from './migrations/0128-queue-colours.ts';
import * as m0129 from './migrations/0129-queue-schedulers.ts';
import * as m0130 from './migrations/0130-pauses.ts';
import * as m0131 from './migrations/0131-queue-calendar.ts';
import * as m0132 from './migrations/0132-restart-after-print.ts';
import * as m0133 from './migrations/0133-printer-modes.ts';
import * as m0134 from './migrations/0134-filament-out.ts';
import * as m0135 from './migrations/0135-bed-measurement-failed-reason.ts';
import * as m0136 from './migrations/0136-unread-fields.ts';
import * as m0137 from './migrations/0137-row-rules-follow-order.ts';
import * as m0138 from './migrations/0138-location-assumed-days.ts';
import * as m0139 from './migrations/0139-new-printers-manual.ts';
import * as m0140 from './migrations/0140-heater-bed-measurement.ts';
import * as m0141 from './migrations/0141-notification-routing.ts';
import * as m0142 from './migrations/0142-quiet-modes-reports.ts';
import * as m0143 from './migrations/0143-run-first-start.ts';
import * as m0144 from './migrations/0144-notification-run.ts';
import * as m0145 from './migrations/0145-queue-shift-people.ts';
import * as m0146 from './migrations/0146-shared-order-counter.ts';
import * as m0147 from './migrations/0147-printer-repair.ts';
import * as m0148 from './migrations/0148-service-file-repair-all-rejected.ts';
import * as m0149 from './migrations/0149-printer-downtime.ts';
import * as m0150 from './migrations/0150-built-files.ts';
import * as m0151 from './migrations/0151-queue-conditions.ts';
import * as m0152 from './migrations/0152-unlinked-spools.ts';
import * as m0153 from './migrations/0153-camera-feeds.ts';
import * as m0154 from './migrations/0154-plate-current-version.ts';
import * as m0155 from './migrations/0155-colour-other-names.ts';
import * as m0156 from './migrations/0156-ai-connections.ts';
import * as m0157 from './migrations/0157-ai-key-expiry.ts';
import * as m0158 from './migrations/0158-ai-use-extras.ts';
import * as m0159 from './migrations/0159-filament-effects.ts';
import * as m0160 from './migrations/0160-printer-log-stretches.ts';
import * as m0161 from './migrations/0161-blocked-users.ts';
import * as m0162 from './migrations/0162-password-resets.ts';
import * as m0163 from './migrations/0163-reject-reasons.ts';
import * as m0164 from './migrations/0164-passkeys.ts';
import * as m0165 from './migrations/0165-notification-locations.ts';
import * as m0166 from './migrations/0166-push-devices.ts';
import * as m0167 from './migrations/0167-printer-tools.ts';
import * as m0168 from './migrations/0168-deleted-colours.ts';
import * as m0169 from './migrations/0169-sensor-tools.ts';
import * as m0170 from './migrations/0170-filament-changes.ts';
import * as m0171 from './migrations/0171-teams.ts';
import * as m0172 from './migrations/0172-ai-clients.ts';
import * as m0173 from './migrations/0173-restored-reason.ts';
import * as m0174 from './migrations/0174-spool-weights.ts';
import * as m0175 from './migrations/0175-repeated-gcode.ts';
import * as m0176 from './migrations/0176-order-dates.ts';
import * as m0177 from './migrations/0177-queue-settings.ts';
import * as m0178 from './migrations/0178-proposals.ts';
import * as m0179 from './migrations/0179-order-pauses.ts';
import * as m0180 from './migrations/0180-reported-tool-spool.ts';
import * as m0181 from './migrations/0181-fill-beds.ts';
import * as m0182 from './migrations/0182-fill-jobs.ts';
import * as m0183 from './migrations/0183-part-merges.ts';
import * as m0184 from './migrations/0184-fill-bed-projects.ts';

export interface MigrateOptions {
  /** Where migrations report data they could not carry over; ignored by default. */
  warn?: MigrationWarn;
  /**
   * The folder of the `disk` file backend (`PB_FILES_DIR`). Migrations that move stored files need
   * it; a database with nothing to move migrates without it.
   */
  filesDir?: string;
  /**
   * Called once when another session holds the migration lock and this run starts to wait for it,
   * with that session's PostgreSQL process id (null when it cannot be read).
   */
  waiting?: (holder: { pid: number | null }) => void;
  /**
   * How long to wait for the migration lock; `MIGRATION_LOCK_WAIT_MS` by default. The server sets it
   * from `PB_MIGRATION_LOCK_WAIT_MIN`; tests shorten it.
   */
  lockWaitMs?: number;
}

/** The advisory lock key for migrations: "barr" in ASCII. No other lock in the code uses it. */
export const MIGRATION_LOCK_KEY = 1_650_553_458;

/** How long a second copy waits for the migration lock by default (spec 9.3). */
export const MIGRATION_LOCK_WAIT_MS = 10 * 60_000;

/** A wait in whole minutes, rounded down; one under a minute, which only tests use, in seconds. */
function waitedFor(ms: number): string {
  if (ms < 60_000) return `${ms / 1000} seconds`;
  const minutes = Math.floor(ms / 60_000);
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

/** Another session held the migration lock for longer than the run would wait. */
export class MigrationLockTimeoutError extends Error {
  /** The PostgreSQL process id of the session that held the lock, when it could be read. */
  readonly holderPid: number | null;

  constructor(waitedMs: number, holderPid: number | null) {
    const holder = holderPid === null ? 'process unknown' : `PostgreSQL process ${holderPid}`;
    super(
      `Waited ${waitedFor(waitedMs)} for the migration lock. Another copy of the server holds it (${holder}). Stop that copy, or let it finish migrating, and start this one again.`,
    );
    this.name = 'MigrationLockTimeoutError';
    this.holderPid = holderPid;
  }
}

/** Migrations in order. New ones are added here; names never change once released. */
export const MIGRATIONS: Record<string, Migration> = {
  '0001-printers': m0001,
  '0002-accounts': m0002,
  '0003-channel-links': m0003,
  '0004-settings': m0004,
  '0005-places': m0005,
  '0006-channel-chat-kind': m0006,
  '0007-notification-reason': m0007,
  '0008-notification-reads': m0008,
  '0009-notifications-manage': m0009,
  '0010-printer-models': m0010,
  '0011-channel-bots': m0011,
  '0012-clearing-holds': m0012,
  '0013-notification-hold': m0013,
  '0014-printer-log': m0014,
  '0015-notification-descriptions': m0015,
  '0016-on-my-way': m0016,
  '0017-print-finished-at': m0017,
  '0018-config-backups': m0018,
  '0019-on-my-way-checks': m0019,
  '0020-hidden-temperature-series': m0020,
  '0021-hidden-cameras': m0021,
  '0022-setting-values': m0022,
  '0023-bed-measurements': m0023,
  '0024-notification-bed': m0024,
  '0025-profile-setting-values': m0025,
  '0026-builtin-roles': m0026,
  '0027-stored-files': m0027,
  '0028-config-files': m0028,
  '0029-image-files': m0029,
  '0030-locations': m0030,
  '0031-setting-levels': m0031,
  '0032-on-my-way-location': m0032,
  '0033-schedules': m0033,
  '0034-print-blocks': m0034,
  '0035-power-sources': m0035,
  '0036-notification-recipients': m0036,
  '0037-manual-filament': m0037,
  '0038-hold-announce': m0038,
  '0039-spoolman-spool': m0039,
  '0040-needs-check-sight': m0040,
  '0041-lights': m0041,
  '0042-printer-archive': m0042,
  '0043-archive-permissions': m0043,
  '0044-notification-group': m0044,
  '0045-notification-closing': m0045,
  '0046-catalog': m0046,
  '0047-external-services': m0047,
  '0048-colours': m0048,
  '0049-plates': m0049,
  '0050-orders': m0050,
  '0051-stock': m0051,
  '0052-spoolman-login': m0052,
  '0053-batch-numbers': m0053,
  '0054-power-chain': m0054,
  '0055-start-cost-setting': m0055,
  '0056-preheat-timeout-reason': m0056,
  '0057-plate-uploads': m0057,
  '0058-notification-upload': m0058,
  '0059-slicer-endpoints': m0059,
  '0060-printer-files': m0060,
  '0061-print-runs': m0061,
  '0062-shared-files-folder': m0062,
  '0063-distributions': m0063,
  '0064-private-chats': m0064,
  '0065-pause': m0065,
  '0066-file-compression': m0066,
  '0067-run-filament-changes': m0067,
  '0068-version-files-deleted': m0068,
  '0069-queue-serving': m0069,
  '0070-run-outcome': m0070,
  '0071-run-rejects-description': m0071,
  '0072-notification-details-entered': m0072,
  '0073-queue-customer-set-null': m0073,
  '0074-run-rejects-untaken': m0074,
  '0075-service-files': m0075,
  '0076-bound-printer-files': m0076,
  '0077-service-file-repair': m0077,
  '0078-shift-notices': m0078,
  '0079-view-permissions': m0079,
  '0080-merge-stock-lots': m0080,
  '0081-notification-upload-decided': m0081,
  '0082-homing-failed-reason': m0082,
  '0083-printer-last-job-file': m0083,
  '0084-filament-density-corrections': m0084,
  '0085-print-run-printed-time': m0085,
  '0086-printer-spool-history': m0086,
  '0087-schedule-breaks': m0087,
  '0088-hassle-and-free-time': m0088,
  '0089-print-run-filament-curve': m0089,
  '0090-scheduler-reservations': m0090,
  '0091-scheduler-decision-log': m0091,
  '0092-pause-file-and-print-time': m0092,
  '0093-personal-slicer-addresses': m0093,
  '0094-scheduler-person-picks': m0094,
  '0095-version-nozzle': m0095,
  '0096-run-nozzle-targets': m0096,
  '0097-heater-actions': m0097,
  '0098-action-via': m0098,
  '0099-channel-record': m0099,
  '0100-shift-end-questions': m0100,
  '0101-light-log-message': m0101,
  '0102-kiosks': m0102,
  '0103-plate-version-settings': m0103,
  '0104-plate-version-projects': m0104,
  '0105-presence-set-by': m0105,
  '0106-notification-block': m0106,
  '0107-printer-manual-by-control': m0107,
  '0108-printer-log-actor': m0108,
  '0109-exception-other-hours': m0109,
  '0110-printer-job-history': m0110,
  '0111-quiet-hours': m0111,
  '0112-slicer-plate-links': m0112,
  '0113-spool-history-by-hand': m0113,
  '0114-schedule-free-hours': m0114,
  '0115-one-off-files': m0115,
  '0116-scheduler-mode-changes': m0116,
  '0117-google-identities': m0117,
  '0118-channel-link-switches': m0118,
  '0119-stock-counted': m0119,
  '0120-notification-shelf': m0120,
  '0121-on-my-way-kind': m0121,
  '0122-stock-counted-scope': m0122,
  '0123-farewell-message': m0123,
  '0124-remove-old-scheduler': m0124,
  '0125-remove-stock': m0125,
  '0126-queues-and-rows': m0126,
  '0127-player': m0127,
  '0128-queue-colours': m0128,
  '0129-queue-schedulers': m0129,
  '0130-pauses': m0130,
  '0131-queue-calendar': m0131,
  '0132-restart-after-print': m0132,
  '0133-printer-modes': m0133,
  '0134-filament-out': m0134,
  '0135-bed-measurement-failed-reason': m0135,
  '0136-unread-fields': m0136,
  '0137-row-rules-follow-order': m0137,
  '0138-location-assumed-days': m0138,
  '0139-new-printers-manual': m0139,
  '0140-heater-bed-measurement': m0140,
  '0141-notification-routing': m0141,
  '0142-quiet-modes-reports': m0142,
  '0143-run-first-start': m0143,
  '0144-notification-run': m0144,
  '0145-queue-shift-people': m0145,
  '0146-shared-order-counter': m0146,
  '0147-printer-repair': m0147,
  '0148-service-file-repair-all-rejected': m0148,
  '0149-printer-downtime': m0149,
  '0150-built-files': m0150,
  '0151-queue-conditions': m0151,
  '0152-unlinked-spools': m0152,
  '0153-camera-feeds': m0153,
  '0154-plate-current-version': m0154,
  '0155-colour-other-names': m0155,
  '0156-ai-connections': m0156,
  '0157-ai-key-expiry': m0157,
  '0158-ai-use-extras': m0158,
  '0159-filament-effects': m0159,
  '0160-printer-log-stretches': m0160,
  '0161-blocked-users': m0161,
  '0162-password-resets': m0162,
  '0163-reject-reasons': m0163,
  '0164-passkeys': m0164,
  '0165-notification-locations': m0165,
  '0166-push-devices': m0166,
  '0167-printer-tools': m0167,
  '0168-deleted-colours': m0168,
  '0169-sensor-tools': m0169,
  '0170-filament-changes': m0170,
  '0171-teams': m0171,
  '0172-ai-clients': m0172,
  '0173-restored-reason': m0173,
  '0174-spool-weights': m0174,
  '0175-repeated-gcode': m0175,
  '0176-order-dates': m0176,
  '0177-queue-settings': m0177,
  '0178-proposals': m0178,
  '0179-order-pauses': m0179,
  '0180-reported-tool-spool': m0180,
  '0181-fill-beds': m0181,
  '0182-fill-jobs': m0182,
  '0183-part-merges': m0183,
  '0184-fill-bed-projects': m0184,
};

function migrator(db: Kysely<Database>, options: MigrateOptions = {}): Migrator {
  const { warn, filesDir } = options;
  const moving = filesDir === undefined ? {} : { filesDir };
  const migrations: Record<string, Migration> = {
    ...MIGRATIONS,
    '0029-image-files': {
      up: (db: Kysely<unknown>) => m0029.up(db, moving),
      down: (db: Kysely<unknown>) => m0029.down(db, moving),
    },
  };
  if (warn !== undefined) {
    migrations['0005-places'] = { ...m0005, up: (db: Kysely<unknown>) => m0005.up(db, warn) };
    migrations['0026-builtin-roles'] = {
      ...m0026,
      up: (db: Kysely<unknown>) => m0026.up(db, warn),
    };
  }
  return new Migrator({ db, provider: { getMigrations: async () => migrations } });
}

/**
 * Keeps the id of the files volume in `system_state` before the migrations run. They run in one
 * transaction, and one that fails rolls the database back, but the volume marker that migration
 * 0029 wrote stays on the disk; the next run must find the same id. A fresh database, without
 * `system_state` yet, has nothing to move.
 */
async function keepFilesVolumeId(db: Kysely<Database>): Promise<void> {
  const { rows } = await sql<{ name: string | null }>`
    select to_regclass('system_state')::text as name`.execute(db);
  if (rows[0]?.name == null) return;
  await sql`insert into system_state (key, value) values ('files_volume', ${JSON.stringify(randomUUID())})
    on conflict (key) do nothing`.execute(db);
}

function raise(error: unknown): void {
  if (error !== undefined) {
    throw error instanceof Error ? error : new Error(String(error));
  }
}

/** SQLSTATE `lock_not_available`: PostgreSQL gave up waiting for a lock after `lock_timeout`. */
const LOCK_NOT_AVAILABLE = '55P03';

/**
 * The process id of the session that holds the migration lock in this database, or null when none
 * does. A bigint key below 2³¹ shows in `pg_locks` as `classid` 0 and `objid` the key.
 */
async function lockHolder(conn: Kysely<Database>): Promise<number | null> {
  const { rows } = await sql<{ pid: number }>`
    select pid from pg_locks
    where locktype = 'advisory' and granted
      and database = (select oid from pg_database where datname = current_database())
      and classid = 0 and objid = ${MIGRATION_LOCK_KEY} and objsubid = 1
    limit 1`.execute(conn);
  return rows[0]?.pid ?? null;
}

/**
 * Runs `run` on one connection that holds the migration lock (spec 9.3) for the whole run. When
 * another session holds it, says so through `waiting` and waits up to `lockWaitMs`; `lock_timeout`
 * is set for the waiting statement only, so it does not stay on the pooled connection.
 */
async function underMigrationLock<T>(
  db: Kysely<Database>,
  options: MigrateOptions,
  run: (conn: Kysely<Database>) => Promise<T>,
): Promise<T> {
  const waitMs = options.lockWaitMs ?? MIGRATION_LOCK_WAIT_MS;
  return db.connection().execute(async (conn) => {
    const { rows } = await sql<{ taken: boolean }>`
      select pg_try_advisory_lock(${MIGRATION_LOCK_KEY}) as taken`.execute(conn);
    if (rows[0]?.taken !== true) {
      options.waiting?.({ pid: await lockHolder(conn) });
      try {
        await sql`
          with wait as (select set_config('lock_timeout', ${String(waitMs)}, true))
          select pg_advisory_lock(${MIGRATION_LOCK_KEY}) from wait`.execute(conn);
      } catch (error) {
        if ((error as { code?: unknown }).code !== LOCK_NOT_AVAILABLE) throw error;
        throw new MigrationLockTimeoutError(waitMs, await lockHolder(conn));
      }
    }
    try {
      return await run(conn);
    } finally {
      await sql`select pg_advisory_unlock(${MIGRATION_LOCK_KEY})`.execute(conn);
    }
  });
}

export async function migrateToLatest(
  db: Kysely<Database>,
  options: MigrateOptions = {},
): Promise<void> {
  await underMigrationLock(db, options, async (conn) => {
    await keepFilesVolumeId(conn);
    raise((await migrator(conn, options).migrateToLatest()).error);
  });
}

/** Migrates up or down to the named migration; tests use it to check how a migration moves data. */
export async function migrateTo(
  db: Kysely<Database>,
  name: string,
  options: MigrateOptions = {},
): Promise<void> {
  if (!Object.hasOwn(MIGRATIONS, name)) throw new Error(`Unknown migration ${name}`);
  await underMigrationLock(db, options, async (conn) => {
    await keepFilesVolumeId(conn);
    raise((await migrator(conn, options).migrateTo(name)).error);
  });
}
