import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const OLD_PURPOSES = "'preheat', 'start_cancelled', 'visit_prep', 'take_back', 'person'";

async function allow(db: Kysely<unknown>, purposes: string): Promise<void> {
  await db.schema
    .alterTable('heater_actions')
    .dropConstraint('heater_actions_purpose_check')
    .execute();
  await db.schema
    .alterTable('heater_actions')
    .addCheckConstraint('heater_actions_purpose_check', sql`purpose in (${sql.raw(purposes)})`)
    .execute();
}

const PURPOSES =
  '`preheat`, the bed before a print; `start_cancelled`, the farm’s heat taken off after a start that did not happen; `visit_prep`, a nozzle heated for the person on the way; `take_back`, the target found before `visit_prep` set again; `person`, a person’s command from the app or a channel, such as switching off every heater.';

const COMMENT =
  "One command to one heater, from the farm or from a person (notifications plan R24), with how long the heater took to reach it. The farm follows a command that heats until the heater is within tolerance of it, its target changes, a print starts or goes on, the printer goes away, or three times the printer's pre-heat time passes; a command that lowers the target ends at once. The heat a print file applies by itself is not recorded. Rows are not pruned.";

/** The heat a controlled bed measurement sets and takes off is recorded too (bed level 5.3, 5.5). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await allow(db, `${OLD_PURPOSES}, 'bed_measurement'`);
  await describeTable(db, 'heater_actions', COMMENT, {
    purpose: `${PURPOSES} \`bed_measurement\`, the heat a controlled bed measurement set, and took off when it ended.`,
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from heater_actions where purpose = 'bed_measurement'`.execute(db);
  await allow(db, OLD_PURPOSES);
  await describeTable(db, 'heater_actions', COMMENT, { purpose: PURPOSES });
}
