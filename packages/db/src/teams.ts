import {
  conditionsFromJson,
  conditionsToJson,
  MAX_TEAM_NAME,
  MAX_TEAM_PEOPLE,
  type Queue,
  type Team,
  teamIdsOf,
  writeOutTeams,
} from '@plastic-barrel/core';
import { type Kysely, sql, type Transaction } from 'kysely';
import type { Database } from './database.ts';

type Db = Kysely<Database> | Transaction<Database>;

/** A queue whose conditions name a team. */
export interface TeamUse extends Pick<Queue, 'id' | 'owner' | 'preset' | 'name'> {
  /** The name of the queue's location or printer. */
  ownerName: string;
}

/** A team with the queues that use it. */
export interface TeamRecord extends Team {
  queues: TeamUse[];
}

/** A change to the teams that the rules refuse. */
export class TeamRuleError extends Error {
  readonly code: 'team_not_found' | 'team_exists' | 'bad_team';

  constructor(code: TeamRuleError['code'], message: string) {
    super(message);
    this.name = 'TeamRuleError';
    this.code = code;
  }
}

/** The teams with these ids, by id; every team when `ids` is left out. */
export async function readTeams(db: Db, ids?: readonly string[]): Promise<Map<string, Team>> {
  if (ids?.length === 0) return new Map();
  let query = db
    .selectFrom('teams')
    .innerJoin('team_people', 'team_people.team_id', 'teams.id')
    .select(['teams.id', 'teams.name', 'team_people.user_id'])
    .orderBy(sql`lower(teams.name)`)
    .orderBy('team_people.user_id');
  if (ids !== undefined) query = query.where(sql<string>`teams.id::text`, 'in', [...ids]);
  const teams = new Map<string, Team>();
  for (const row of await query.execute()) {
    const team = teams.get(row.id) ?? { id: row.id, name: row.name, userIds: [] };
    team.userIds.push(row.user_id);
    teams.set(row.id, team);
  }
  return teams;
}

/** The queues whose conditions name any team, with the teams each names. */
async function readUses(db: Db): Promise<Array<{ use: TeamUse; teamIds: string[] }>> {
  const rows = await db
    .selectFrom('queues')
    .leftJoin('locations', 'locations.id', 'queues.location_id')
    .leftJoin('printers', 'printers.id', 'queues.printer_id')
    .select([
      'queues.id',
      'queues.name',
      'queues.preset',
      'queues.location_id',
      'queues.printer_id',
      'queues.conditions',
      'locations.name as location',
      'printers.name as printer',
    ])
    .orderBy(sql`lower(coalesce(locations.name, printers.name))`)
    .orderBy('queues.position')
    .execute();
  return rows
    .map((row) => ({
      teamIds: teamIdsOf(conditionsFromJson(row.conditions)),
      use: {
        id: row.id,
        name: row.name,
        preset: row.preset,
        owner:
          row.location_id !== null
            ? { kind: 'location' as const, id: row.location_id }
            : { kind: 'printer' as const, id: row.printer_id ?? '' },
        ownerName: row.location ?? row.printer ?? '',
      },
    }))
    .filter((one) => one.teamIds.length > 0);
}

function checked(input: { name: string; userIds: string[] }): { name: string; userIds: string[] } {
  const name = input.name.trim();
  const userIds = [...new Set(input.userIds)];
  if (name === '' || name.length > MAX_TEAM_NAME) {
    throw new TeamRuleError('bad_team', `A team needs a name of up to ${MAX_TEAM_NAME} characters`);
  }
  if (userIds.length === 0 || userIds.length > MAX_TEAM_PEOPLE) {
    throw new TeamRuleError('bad_team', `A team has 1 to ${MAX_TEAM_PEOPLE} people`);
  }
  return { name, userIds };
}

/** Runs `work`, answering a name another team has with `team_exists`. */
async function nameTaken<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if ((error as { constraint?: string }).constraint === 'teams_name_unique') {
      throw new TeamRuleError('team_exists', 'Another team has this name');
    }
    throw error;
  }
}

/** The farm's teams (teams spec). */
export class TeamRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Every team by name, with the queues that use it. */
  async list(): Promise<TeamRecord[]> {
    const [teams, uses] = await Promise.all([readTeams(this.#db), readUses(this.#db)]);
    return [...teams.values()].map((team) => ({
      ...team,
      queues: uses.filter((one) => one.teamIds.includes(team.id)).map((one) => one.use),
    }));
  }

  async get(id: string): Promise<TeamRecord> {
    const team = (await this.list()).find((one) => one.id === id);
    if (team === undefined) throw notFound();
    return team;
  }

  async create(input: { name: string; userIds: string[] }): Promise<TeamRecord> {
    const { name, userIds } = checked(input);
    const id = await nameTaken(() =>
      this.#db.transaction().execute(async (trx) => {
        const row = await trx
          .insertInto('teams')
          .values({ name })
          .returning('id')
          .executeTakeFirstOrThrow();
        await setPeople(trx, row.id, userIds);
        return row.id;
      }),
    );
    return this.get(id);
  }

  /** Renames a team and gives it these people in place of the ones it had. */
  async update(id: string, input: { name: string; userIds: string[] }): Promise<TeamRecord> {
    const { name, userIds } = checked(input);
    await nameTaken(() =>
      this.#db.transaction().execute(async (trx) => {
        const row = await trx
          .updateTable('teams')
          .set({ name })
          .where('id', '=', id)
          .returning('id')
          .executeTakeFirst();
        if (row === undefined) throw notFound();
        await setPeople(trx, id, userIds);
      }),
    );
    return this.get(id);
  }

  /**
   * Deletes a team and writes its people into every condition that names it, so the queues decide as
   * they did; the ids of those queues.
   */
  async delete(id: string): Promise<string[]> {
    return this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('teams')
        .select('id')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      const team = (await readTeams(trx, [id])).get(id);
      if (row === undefined || team === undefined) throw notFound();
      // Nobody changes a queue between reading its conditions and writing them back. The table's lock
      // comes before the rows', as where the queues are put in order.
      await sql`lock table queues in row exclusive mode`.execute(trx);
      const queues = await trx
        .selectFrom('queues')
        .select(['id', 'conditions'])
        .orderBy('id')
        .forUpdate()
        .execute();
      const changed: string[] = [];
      for (const queue of queues) {
        const tree = conditionsFromJson(queue.conditions);
        if (!teamIdsOf(tree).includes(id)) continue;
        await trx
          .updateTable('queues')
          .set({ conditions: JSON.stringify(conditionsToJson(writeOutTeams(tree, [team]))) })
          .where('id', '=', queue.id)
          .execute();
        changed.push(queue.id);
      }
      await trx.deleteFrom('teams').where('id', '=', id).execute();
      return changed;
    });
  }
}

function notFound(): TeamRuleError {
  return new TeamRuleError('team_not_found', 'No such team');
}

async function setPeople(trx: Transaction<Database>, teamId: string, userIds: string[]) {
  await trx.deleteFrom('team_people').where('team_id', '=', teamId).execute();
  await trx
    .insertInto('team_people')
    .values(userIds.map((userId) => ({ team_id: teamId, user_id: userId })))
    .execute();
}
