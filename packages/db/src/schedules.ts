import type {
  ActionVia,
  PresenceChange,
  WeeklyBreak,
  WeeklyFreeHours,
  WeeklyStretch,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql } from 'kysely';
import type { Database, PresenceChangesTable } from './database.ts';

/**
 * A weekly schedule: its stretches, the breaks inside them and the hours with time for hassle
 * plates (scheduler spec 4.1, 4.1b, 17.4).
 */
export interface WeekSchedule {
  weekly: WeeklyStretch[];
  breaks: WeeklyBreak[];
  freeHours: WeeklyFreeHours[];
}

/** Who did something; `userId` is null once that account is deleted. */
export interface SetBy {
  userId: string | null;
  username: string;
}

/** A person's week with who changed it last and when; both null when not known. */
export interface PersonWeekSchedule extends WeekSchedule {
  changedBy: SetBy | null;
  changedAt: Date | null;
}

/** A date exception of one person or, with `userId` null, of the location's staffed hours. */
export interface ScheduleException {
  id: string;
  userId: string | null;
  /** Local date, "YYYY-MM-DD". */
  date: string;
  kind: 'off' | 'present';
  /** Local "HH:MM"; null for `off`. */
  from: string | null;
  to: string | null;
  /** Read on the location's rows only. */
  avoidRunouts: boolean;
  /** Local "HH:MM" of the flexible end of a `present` stretch; null for none. */
  latest: string | null;
  /** A `present` stretch that takes the place of the week's stretches that date. */
  instead: boolean;
  /** Who set it; null for exceptions set before it was kept. */
  setBy: SetBy | null;
}

/** An exception with the location it is at. */
export type LocatedScheduleException = ScheduleException & { locationId: string };

/** An exception to set; without `latest` and `instead` it adds a plain stretch. */
export type ScheduleExceptionInput = Omit<
  ScheduleException,
  'id' | 'setBy' | 'latest' | 'instead'
> &
  Partial<Pick<ScheduleException, 'latest' | 'instead'>>;

/** An announced change with who said it and when. */
export type ScheduleChange = PresenceChange & {
  id: string;
  saidAt: Date;
  /** Null once that account is deleted. */
  saidById: string | null;
  saidByName: string;
  /** Where it was said; null when not known. */
  via: ActionVia | null;
};

/** Weekly schedules, staffed hours, date exceptions and announced changes (scheduler spec 4.1, 4.2). */
export class ScheduleRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** A person's week at a location with who changed it last; empty when they have none. */
  async personWeek(userId: string, locationId: string): Promise<PersonWeekSchedule> {
    const row = await this.#db
      .selectFrom('person_schedules')
      .select(['weekly', 'breaks', 'free_hours', 'updated_at', 'changed_by_id', 'changed_by_name'])
      .where('user_id', '=', userId)
      .where('location_id', '=', locationId)
      .executeTakeFirst();
    return {
      ...weekOf(row),
      changedBy: setByOf(row?.changed_by_id ?? null, row?.changed_by_name ?? null),
      changedAt: row?.changed_by_name == null ? null : row.updated_at,
    };
  }

  /**
   * Sets a person's week; without `breaks` or `freeHours` the stored ones stay. `by` is who changed
   * it, the person themselves or someone who manages presence.
   */
  async setPersonSchedule(
    userId: string,
    locationId: string,
    weekly: WeeklyStretch[],
    now: Date,
    breaks?: WeeklyBreak[],
    by?: { id: string | null; name: string },
    freeHours?: WeeklyFreeHours[],
  ): Promise<void> {
    const values = {
      weekly: JSON.stringify(weekly),
      ...(breaks === undefined ? {} : { breaks: JSON.stringify(breaks) }),
      ...(freeHours === undefined ? {} : { free_hours: JSON.stringify(freeHours) }),
      updated_at: now,
      changed_by_id: by?.id ?? null,
      changed_by_name: by?.name ?? null,
    };
    await this.#db
      .insertInto('person_schedules')
      .values({ user_id: userId, location_id: locationId, ...values })
      .onConflict((oc) => oc.columns(['user_id', 'location_id']).doUpdateSet(values))
      .execute();
  }

  /** The staffed hours of a location with their breaks and free hours; empty when none are set. */
  async locationWeek(locationId: string): Promise<WeekSchedule> {
    const row = await this.#db
      .selectFrom('location_hours')
      .select(['weekly', 'breaks', 'free_hours'])
      .where('location_id', '=', locationId)
      .executeTakeFirst();
    return weekOf(row);
  }

  /** Sets the staffed hours; without `breaks` or `freeHours` the stored ones stay. */
  async setLocationHours(
    locationId: string,
    weekly: WeeklyStretch[],
    now: Date,
    breaks?: WeeklyBreak[],
    freeHours?: WeeklyFreeHours[],
  ): Promise<void> {
    const values = {
      weekly: JSON.stringify(weekly),
      ...(breaks === undefined ? {} : { breaks: JSON.stringify(breaks) }),
      ...(freeHours === undefined ? {} : { free_hours: JSON.stringify(freeHours) }),
      updated_at: now,
    };
    await this.#db
      .insertInto('location_hours')
      .values({ location_id: locationId, ...values })
      .onConflict((oc) => oc.column('location_id').doUpdateSet(values))
      .execute();
  }

  /** Exceptions on local dates from `fromDate` to `toDate`, both "YYYY-MM-DD" and inclusive. */
  async exceptions(
    locationId: string,
    fromDate: string,
    toDate: string,
  ): Promise<ScheduleException[]> {
    const rows = await this.#db
      .selectFrom('schedule_exceptions')
      .select([
        'id',
        'user_id',
        sql<string>`to_char(date, 'YYYY-MM-DD')`.as('day'),
        'kind',
        'from_hhmm',
        'to_hhmm',
        'avoid_runouts',
        'latest_hhmm',
        'instead',
        'set_by_id',
        'set_by_name',
      ])
      .where('location_id', '=', locationId)
      .where(sql<boolean>`date >= ${fromDate}::date`)
      .where(sql<boolean>`date <= ${toDate}::date`)
      .orderBy(sql`date`)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      date: row.day,
      kind: row.kind,
      from: row.from_hhmm,
      to: row.to_hhmm,
      avoidRunouts: row.avoid_runouts,
      latest: row.latest_hhmm,
      instead: row.instead,
      setBy: setByOf(row.set_by_id, row.set_by_name),
    }));
  }

  /** One exception by id, or null when there is none. */
  async exception(id: string): Promise<LocatedScheduleException | null> {
    const row = await this.#db
      .selectFrom('schedule_exceptions')
      .select([
        'id',
        'location_id',
        'user_id',
        sql<string>`to_char(date, 'YYYY-MM-DD')`.as('day'),
        'kind',
        'from_hhmm',
        'to_hhmm',
        'avoid_runouts',
        'latest_hhmm',
        'instead',
        'set_by_id',
        'set_by_name',
      ])
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) return null;
    return {
      id: row.id,
      locationId: row.location_id,
      userId: row.user_id,
      date: row.day,
      kind: row.kind,
      from: row.from_hhmm,
      to: row.to_hhmm,
      avoidRunouts: row.avoid_runouts,
      latest: row.latest_hhmm,
      instead: row.instead,
      setBy: setByOf(row.set_by_id, row.set_by_name),
    };
  }

  /**
   * Sets the exception of that person (or the location) on that date, replacing the old one; `by`
   * is who set it.
   */
  async setException(
    locationId: string,
    exception: ScheduleExceptionInput,
    by?: { id: string | null; name: string },
  ): Promise<string> {
    const values = {
      kind: exception.kind,
      from_hhmm: exception.from,
      to_hhmm: exception.to,
      avoid_runouts: exception.avoidRunouts,
      latest_hhmm: exception.kind === 'present' ? (exception.latest ?? null) : null,
      instead: exception.kind === 'present' && exception.instead === true,
      set_by_id: by?.id ?? null,
      set_by_name: by?.name ?? null,
    };
    const row = await this.#db
      .insertInto('schedule_exceptions')
      .values({
        location_id: locationId,
        user_id: exception.userId,
        date: exception.date,
        ...values,
      })
      .onConflict((oc) => oc.columns(['location_id', 'user_id', 'date']).doUpdateSet(values))
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  async removeException(id: string): Promise<void> {
    await this.#db.deleteFrom('schedule_exceptions').where('id', '=', id).execute();
  }

  /** One person's changes said at or after `since`, oldest first. */
  async changesOf(locationId: string, since: Date, userId: string): Promise<ScheduleChange[]> {
    const rows = await this.#db
      .selectFrom('presence_changes')
      .selectAll()
      .where('location_id', '=', locationId)
      .where('user_id', '=', userId)
      .where('said_at', '>=', since)
      .orderBy('said_at')
      .orderBy('id')
      .execute();
    return rows.map(toChange);
  }

  /** Changes said at or after `since`, oldest first. */
  async changes(locationId: string, since: Date): Promise<ScheduleChange[]> {
    const rows = await this.#db
      .selectFrom('presence_changes')
      .selectAll()
      .where('location_id', '=', locationId)
      .where('said_at', '>=', since)
      .orderBy('said_at')
      .orderBy('id')
      .execute();
    return rows.map(toChange);
  }

  /**
   * Stores a change; `by.id` is null for one not made by an account, `via` says where it was said
   * (null when not known).
   */
  async addChange(
    change: PresenceChange,
    by: { id: string | null; name: string },
    saidAt: Date,
    via: ActionVia | null = null,
  ): Promise<string> {
    const times = (() => {
      switch (change.kind) {
        case 'stay_until':
          return { at: change.until, from_at: null, to_at: null };
        case 'leave_at':
        case 'busy':
          return { at: change.at, from_at: null, to_at: null };
        default:
          return { at: null, from_at: change.from, to_at: change.to };
      }
    })();
    const row = await this.#db
      .insertInto('presence_changes')
      .values({
        user_id: change.userId,
        location_id: change.locationId,
        kind: change.kind,
        ...times,
        said_at: saidAt,
        said_by_id: by.id,
        said_by_name: by.name,
        via,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  /** Deletes the changes said before `before`; returns how many. */
  async pruneChanges(before: Date): Promise<number> {
    const result = await this.#db
      .deleteFrom('presence_changes')
      .where('said_at', '<', before)
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  /**
   * People who work at the location (H27): those with a person schedule there, or an exception
   * on a date from `since` on, or a change said since then. Distinct, sorted.
   */
  async peopleAt(locationId: string, since: Date): Promise<string[]> {
    const sinceDate = since.toISOString().slice(0, 10);
    const result = await sql<{ user_id: string }>`
      select user_id from person_schedules
        where location_id = ${locationId} and jsonb_array_length(weekly) > 0
      union
      select user_id from schedule_exceptions
        where location_id = ${locationId} and user_id is not null and date >= ${sinceDate}::date
      union
      select user_id from presence_changes
        where location_id = ${locationId} and user_id is not null and said_at >= ${since}
      order by user_id`.execute(this.#db);
    return result.rows.map((row) => row.user_id);
  }
}

function setByOf(id: string | null, name: string | null): SetBy | null {
  return name === null ? null : { userId: id, username: name };
}

function weekOf(
  row: { weekly: unknown; breaks: unknown; free_hours: unknown } | undefined,
): WeekSchedule {
  return row === undefined
    ? { weekly: [], breaks: [], freeHours: [] }
    : {
        weekly: row.weekly as WeeklyStretch[],
        breaks: row.breaks as WeeklyBreak[],
        freeHours: row.free_hours as WeeklyFreeHours[],
      };
}

function toChange(row: Selectable<PresenceChangesTable>): ScheduleChange {
  const said = {
    id: row.id,
    saidAt: row.said_at,
    saidById: row.said_by_id,
    saidByName: row.said_by_name,
    via: row.via,
  };
  const base = { userId: row.user_id as string, locationId: row.location_id };
  switch (row.kind) {
    case 'stay_until':
      return { ...said, ...base, kind: 'stay_until', until: row.at as Date };
    case 'leave_at':
      return { ...said, ...base, kind: 'leave_at', at: row.at as Date };
    case 'busy':
      return { ...said, ...base, kind: 'busy', at: row.at as Date };
    case 'free':
      return {
        ...said,
        ...base,
        kind: 'free',
        from: row.from_at as Date,
        to: row.to_at as Date,
      };
    case 'coming':
      return {
        ...said,
        ...base,
        kind: 'coming',
        from: row.from_at as Date,
        to: row.to_at as Date,
      };
    case 'not_coming':
      return {
        ...said,
        userId: row.user_id,
        locationId: row.location_id,
        kind: 'not_coming',
        from: row.from_at as Date,
        to: row.to_at as Date,
      };
  }
}
