import { randomBytes, randomUUID } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from './database.ts';

/** A touch screen with buttons, or a display board with nothing to press (kiosk design, section 2). */
export type KioskKind = 'touch' | 'board';

/**
 * What a kiosk that does not show everything shows (kiosk design, section 13a): whole locations,
 * places and single printers, by id. Empty lists show nothing.
 */
export interface KioskShows {
  locations: string[];
  places: string[];
  printers: string[];
}

/** One screen signed in as a kiosk: a session with a screen id (kiosk design, section 4). */
export interface ScreenRecord {
  id: string;
  name: string;
  /** The username of whoever connected it. */
  connectedBy: string;
  connectedAt: Date;
  lastSeenAt: Date | null;
}

export interface KioskRecord {
  /** The kiosk's user id. */
  id: string;
  name: string;
  kind: KioskKind;
  roles: string[];
  /** Null when the kiosk shows every printer. */
  shows: KioskShows | null;
  screens: ScreenRecord[];
  createdAt: Date;
}

/** What the auth plugin needs to know about a signed-in kiosk. */
export interface KioskIdentity {
  id: string;
  name: string;
  kind: KioskKind;
  shows: KioskShows | null;
}

export interface NewKiosk {
  name: string;
  kind: KioskKind;
  roles: string[];
  shows?: KioskShows | null;
}

export type KioskChanges = Partial<{
  name: string;
  kind: KioskKind;
  roles: string[];
  shows: KioskShows | null;
}>;

export interface NewScreen {
  kioskId: string;
  /** SHA-256 of the session cookie. */
  tokenHash: string;
  /** Null names the screen after the first free number. */
  name: string | null;
  connectedBy: string;
}

export interface NewPairing {
  kind: 'qr' | 'code';
  codeHash: string;
  /** For a QR pairing, the hash of the secret only the asking screen holds. */
  secretHash: string | null;
  kioskId: string | null;
  screenName: string | null;
  approvedBy: string | null;
  expiresAt: Date;
}

export type PairingClaim =
  | { status: 'waiting' }
  | { status: 'approved'; kioskId: string; screenName: string | null; approvedBy: string };

export type KioskRuleCode =
  | 'kiosk_name_taken'
  | 'unknown_roles'
  | 'admin_role_protected'
  | 'shows_not_found';

/** A kiosk change the rules refuse; nothing was written. */
export class KioskRuleError extends Error {
  readonly code: KioskRuleCode;

  constructor(code: KioskRuleCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** How often a screen's contact is written at most (kiosk design, section 4). */
export const SCREEN_TOUCH_MS = 60_000;

/** A password hash that no password matches, so nobody signs in as a kiosk with one. */
const NO_PASSWORD = '!';

/**
 * Kiosks, the shared screens at the farm (kiosk design, sections 1 to 4 and 13a). A kiosk is a user
 * with a row in `kiosks`; each of its screens is a session with a screen id. A kiosk never holds an
 * `is_admin` role.
 */
export class KioskRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async create(input: NewKiosk, now: Date): Promise<KioskRecord> {
    const id = await this.#db.transaction().execute(async (trx) => {
      await checkRoles(trx, input.roles);
      await checkNameFree(trx, input.name, null);
      const user = await trx
        .insertInto('users')
        .values({ username: `kiosk-${randomBytes(4).toString('hex')}`, password_hash: NO_PASSWORD })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('kiosks')
        .values({
          user_id: user.id,
          name: input.name,
          kind: input.kind,
          shows_all: input.shows == null,
          created_at: now,
        })
        .execute();
      await setRoles(trx, user.id, input.roles);
      await setShows(trx, user.id, input.shows ?? null);
      return user.id;
    });
    return (await this.get(id)) as KioskRecord;
  }

  async list(): Promise<KioskRecord[]> {
    const rows = await this.#db.selectFrom('kiosks').select('user_id').orderBy('name').execute();
    const kiosks = await Promise.all(rows.map((row) => this.get(row.user_id)));
    return kiosks.filter((kiosk): kiosk is KioskRecord => kiosk !== null);
  }

  async get(id: string): Promise<KioskRecord | null> {
    const identity = await this.findByUser(id);
    if (identity === null) return null;
    const row = await this.#db
      .selectFrom('kiosks')
      .select('created_at')
      .where('user_id', '=', id)
      .executeTakeFirstOrThrow();
    const roles = await this.#db
      .selectFrom('user_roles')
      .select('role')
      .where('user_id', '=', id)
      .orderBy('role')
      .execute();
    const screens = await this.#db
      .selectFrom('sessions')
      .select(['screen_id', 'screen_name', 'connected_by', 'connected_at', 'last_seen_at'])
      .where('user_id', '=', id)
      .where('screen_id', 'is not', null)
      .orderBy('screen_name')
      .execute();
    return {
      ...identity,
      roles: roles.map((role) => role.role),
      screens: screens.map((screen) => ({
        id: screen.screen_id as string,
        name: screen.screen_name ?? '',
        connectedBy: screen.connected_by ?? '',
        connectedAt: screen.connected_at as Date,
        lastSeenAt: screen.last_seen_at,
      })),
      createdAt: row.created_at,
    };
  }

  /** The kiosk behind a user, or null for a person. */
  async findByUser(userId: string): Promise<KioskIdentity | null> {
    const row = await this.#db
      .selectFrom('kiosks')
      .select(['user_id', 'name', 'kind', 'shows_all'])
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (row === undefined) return null;
    return {
      id: row.user_id,
      name: row.name,
      kind: row.kind,
      shows: row.shows_all ? null : await this.#shows(userId),
    };
  }

  /** The screen behind a session and its kiosk, or null for a person's session. */
  async findScreen(
    tokenHash: string,
  ): Promise<{ screenId: string; screenName: string; kiosk: KioskIdentity } | null> {
    const row = await this.#db
      .selectFrom('sessions')
      .innerJoin('kiosks', 'kiosks.user_id', 'sessions.user_id')
      .select([
        'sessions.screen_id',
        'sessions.screen_name',
        'kiosks.user_id',
        'kiosks.name',
        'kiosks.kind',
        'kiosks.shows_all',
      ])
      .where('sessions.id', '=', tokenHash)
      .where('sessions.screen_id', 'is not', null)
      .executeTakeFirst();
    if (row === undefined) return null;
    return {
      screenId: row.screen_id as string,
      screenName: row.screen_name ?? '',
      kiosk: {
        id: row.user_id,
        name: row.name,
        kind: row.kind,
        shows: row.shows_all ? null : await this.#shows(row.user_id),
      },
    };
  }

  /** How many kiosks hold each role, for the role list (built-in roles design, section 6). */
  async countByRole(): Promise<Map<string, number>> {
    const rows = await this.#db
      .selectFrom('user_roles')
      .innerJoin('kiosks', 'kiosks.user_id', 'user_roles.user_id')
      .select(['user_roles.role', (eb) => eb.fn.countAll<string>().as('count')])
      .groupBy('user_roles.role')
      .execute();
    return new Map(rows.map((row) => [row.role, Number(row.count)]));
  }

  /** Changes a kiosk; null when there is none with this id. Omitted fields are kept. */
  async update(id: string, changes: KioskChanges): Promise<KioskRecord | null> {
    const found = await this.#db.transaction().execute(async (trx) => {
      const exists = await trx
        .selectFrom('kiosks')
        .select('user_id')
        .where('user_id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (exists === undefined) return false;
      if (changes.roles !== undefined) await checkRoles(trx, changes.roles);
      if (changes.name !== undefined) await checkNameFree(trx, changes.name, id);
      const columns = {
        ...(changes.name === undefined ? {} : { name: changes.name }),
        ...(changes.kind === undefined ? {} : { kind: changes.kind }),
        ...(changes.shows === undefined ? {} : { shows_all: changes.shows === null }),
      };
      if (Object.keys(columns).length > 0) {
        await trx.updateTable('kiosks').set(columns).where('user_id', '=', id).execute();
      }
      if (changes.roles !== undefined) await setRoles(trx, id, changes.roles);
      if (changes.shows !== undefined) await setShows(trx, id, changes.shows);
      return true;
    });
    return found ? this.get(id) : null;
  }

  /** Deletes a kiosk with its user, screens and pairings; false when there is none. */
  async delete(id: string): Promise<boolean> {
    const kiosk = await this.findByUser(id);
    if (kiosk === null) return false;
    const result = await this.#db.deleteFrom('users').where('id', '=', id).executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }

  /**
   * Signs a screen in as the kiosk: a session that also names the screen. A screen without a name
   * gets `defaultName` of the first number no screen of this kiosk is named after.
   */
  async createScreenSession(
    screen: NewScreen,
    defaultName: (n: number) => string,
    now: Date,
    expiresAt: Date,
  ): Promise<ScreenRecord> {
    return this.#db.transaction().execute(async (trx) => {
      // One screen at a time per kiosk picks a number, so two screens never get the same one.
      await trx
        .selectFrom('kiosks')
        .select('user_id')
        .where('user_id', '=', screen.kioskId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      let name = screen.name;
      if (name === null) {
        const taken = new Set(
          (
            await trx
              .selectFrom('sessions')
              .select('screen_name')
              .where('user_id', '=', screen.kioskId)
              .where('screen_id', 'is not', null)
              .execute()
          ).map((row) => row.screen_name),
        );
        let n = 1;
        while (taken.has(defaultName(n))) n += 1;
        name = defaultName(n);
      }
      const id = randomUUID();
      await trx
        .insertInto('sessions')
        .values({
          id: screen.tokenHash,
          user_id: screen.kioskId,
          expires_at: expiresAt,
          screen_id: id,
          screen_name: name,
          connected_by: screen.connectedBy,
          connected_at: now,
          last_seen_at: now,
        })
        .execute();
      return { id, name, connectedBy: screen.connectedBy, connectedAt: now, lastSeenAt: now };
    });
  }

  async renameScreen(kioskId: string, screenId: string, name: string): Promise<boolean> {
    const result = await this.#db
      .updateTable('sessions')
      .set({ screen_name: name })
      .where('user_id', '=', kioskId)
      .where('screen_id', '=', screenId)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  }

  /** Signs a screen out; answers its session hash, or null when there is no such screen. */
  async deleteScreen(kioskId: string, screenId: string): Promise<string | null> {
    const row = await this.#db
      .deleteFrom('sessions')
      .where('user_id', '=', kioskId)
      .where('screen_id', '=', screenId)
      .returning('id')
      .executeTakeFirst();
    return row?.id ?? null;
  }

  /**
   * Records contact from a screen: moves its expiry and its last seen time, at most once a minute
   * (`SCREEN_TOUCH_MS`). Answers whether it wrote, so the caller can send the cookie again with the
   * new expiry. A person's session is never touched.
   */
  async touchScreen(tokenHash: string, now: Date, expiresAt: Date): Promise<boolean> {
    const due = new Date(now.getTime() - SCREEN_TOUCH_MS);
    const result = await this.#db
      .updateTable('sessions')
      .set({ expires_at: expiresAt, last_seen_at: now })
      .where('id', '=', tokenHash)
      .where('screen_id', 'is not', null)
      .where('expires_at', '>', now)
      .where((eb) => eb.or([eb('last_seen_at', 'is', null), eb('last_seen_at', '<=', due)]))
      .executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  }

  /**
   * Starts a pairing (kiosk design, section 3). Answers false when the code is taken, so the caller
   * draws another. Expired pairings are swept on the way.
   */
  async createPairing(pairing: NewPairing, now: Date): Promise<boolean> {
    await this.#db.deleteFrom('kiosk_pairings').where('expires_at', '<=', now).execute();
    const row = await this.#db
      .insertInto('kiosk_pairings')
      .values({
        kind: pairing.kind,
        code_hash: pairing.codeHash,
        secret_hash: pairing.secretHash,
        kiosk_id: pairing.kioskId,
        screen_name: pairing.screenName,
        approved_by: pairing.approvedBy,
        created_at: now,
        expires_at: pairing.expiresAt,
      })
      .onConflict((oc) => oc.doNothing())
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }

  /** A QR pairing that still works, by the hash of its code; null when unknown or expired. */
  async findQrPairing(codeHash: string, now: Date): Promise<{ expiresAt: Date } | null> {
    const row = await this.#db
      .selectFrom('kiosk_pairings')
      .select('expires_at')
      .where('code_hash', '=', codeHash)
      .where('kind', '=', 'qr')
      .where('expires_at', '>', now)
      .executeTakeFirst();
    return row === undefined ? null : { expiresAt: row.expires_at };
  }

  /** Approves a QR pairing for a kiosk; false when the pairing is unknown or expired. */
  async approvePairing(
    codeHash: string,
    approval: { kioskId: string; screenName: string | null; approvedBy: string },
    now: Date,
  ): Promise<boolean> {
    const result = await this.#db
      .updateTable('kiosk_pairings')
      .set({
        kiosk_id: approval.kioskId,
        screen_name: approval.screenName,
        approved_by: approval.approvedBy,
      })
      .where('code_hash', '=', codeHash)
      .where('kind', '=', 'qr')
      .where('expires_at', '>', now)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  }

  /**
   * What the screen holding a QR pairing's secret gets: `waiting` until it is approved, then the
   * approved pairing, once (it is deleted). Null when unknown or expired.
   */
  async claimPairing(secretHash: string, now: Date): Promise<PairingClaim | null> {
    return this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('kiosk_pairings')
        .select(['id', 'kiosk_id', 'screen_name', 'approved_by'])
        .where('secret_hash', '=', secretHash)
        .where('kind', '=', 'qr')
        .where('expires_at', '>', now)
        .forUpdate()
        .executeTakeFirst();
      if (row === undefined) return null;
      if (row.kiosk_id === null || row.approved_by === null) return { status: 'waiting' };
      await trx.deleteFrom('kiosk_pairings').where('id', '=', row.id).execute();
      return {
        status: 'approved',
        kioskId: row.kiosk_id,
        screenName: row.screen_name,
        approvedBy: row.approved_by,
      };
    });
  }

  /** Takes a typed code: the pairing it belongs to, once (it is deleted); null when unknown or expired. */
  async takeCode(
    codeHash: string,
    now: Date,
  ): Promise<{ kioskId: string; approvedBy: string } | null> {
    const row = await this.#db
      .deleteFrom('kiosk_pairings')
      .where('code_hash', '=', codeHash)
      .where('kind', '=', 'code')
      .where('expires_at', '>', now)
      .returning(['kiosk_id', 'approved_by'])
      .executeTakeFirst();
    if (row === undefined || row.kiosk_id === null) return null;
    return { kioskId: row.kiosk_id, approvedBy: row.approved_by ?? '' };
  }

  async #shows(kioskId: string): Promise<KioskShows> {
    const rows = await this.#db
      .selectFrom('kiosk_shows')
      .select(['location_id', 'place_id', 'printer_id'])
      .where('kiosk_id', '=', kioskId)
      .execute();
    const pick = (values: (string | null)[]) =>
      values.filter((value): value is string => value !== null).sort();
    return {
      locations: pick(rows.map((row) => row.location_id)),
      places: pick(rows.map((row) => row.place_id)),
      printers: pick(rows.map((row) => row.printer_id)),
    };
  }
}

/** Refuses roles that do not exist and any `is_admin` role (owner ruling, 2026-10-30). */
async function checkRoles(trx: Transaction<Database>, roles: string[]): Promise<void> {
  if (roles.length === 0) return;
  const rows = await trx
    .selectFrom('roles')
    .select(['name', 'is_admin'])
    .where('name', 'in', roles)
    .execute();
  const known = new Set(rows.map((row) => row.name));
  const unknown = roles.filter((role) => !known.has(role));
  if (unknown.length > 0) {
    throw new KioskRuleError('unknown_roles', `Unknown roles: ${unknown.join(', ')}`);
  }
  if (rows.some((row) => row.is_admin)) {
    throw new KioskRuleError('admin_role_protected', 'A kiosk can never hold an admin role');
  }
}

async function checkNameFree(
  trx: Transaction<Database>,
  name: string,
  except: string | null,
): Promise<void> {
  let query = trx.selectFrom('kiosks').select('user_id').where('name', '=', name);
  if (except !== null) query = query.where('user_id', '!=', except);
  if ((await query.executeTakeFirst()) !== undefined) {
    throw new KioskRuleError('kiosk_name_taken', `A kiosk named ${name} exists already`);
  }
}

async function setRoles(
  trx: Transaction<Database>,
  userId: string,
  roles: string[],
): Promise<void> {
  await trx.deleteFrom('user_roles').where('user_id', '=', userId).execute();
  const unique = [...new Set(roles)];
  if (unique.length === 0) return;
  await trx
    .insertInto('user_roles')
    .values(unique.map((role) => ({ user_id: userId, role })))
    .execute();
}

async function setShows(
  trx: Transaction<Database>,
  kioskId: string,
  shows: KioskShows | null,
): Promise<void> {
  await trx.deleteFrom('kiosk_shows').where('kiosk_id', '=', kioskId).execute();
  if (shows === null) return;
  const rows = [
    ...[...new Set(shows.locations)].map((id) => ({ kiosk_id: kioskId, location_id: id })),
    ...[...new Set(shows.places)].map((id) => ({ kiosk_id: kioskId, place_id: id })),
    ...[...new Set(shows.printers)].map((id) => ({ kiosk_id: kioskId, printer_id: id })),
  ];
  if (rows.length === 0) return;
  try {
    await trx.insertInto('kiosk_shows').values(rows).execute();
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === '23503') {
      throw new KioskRuleError(
        'shows_not_found',
        'A location, place or printer to show does not exist',
      );
    }
    throw error;
  }
}
