import {
  combinationOf,
  type FilamentProfile,
  type LinkSuggestion,
  materialKey,
  type NamedColour,
  type SpoolmanFilament,
  suggestLinks,
  wordKey,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import { CatalogRuleError, uniqueNameOrThrow } from './catalog-errors.ts';
import type { Database, NamedColoursTable } from './database.ts';
import { notNamedOrThrow } from './rule-usage.ts';
import { cleanWords, wordsFreeOrThrow } from './words.ts';

export interface NewNamedColour {
  name: string;
  /** `#rrggbb` in lower case; null for none. */
  hex: string | null;
  /** Other words that mean exactly this colour; trimmed, empty entries and repeats are dropped. */
  otherNames?: readonly string[];
}

/** A named colour as the repository lists it. */
export type StoredColour = NamedColour & {
  /** Whether a person deleted it; it only names itself in rules that asked for it. */
  deleted: boolean;
};

const NAMED_COLUMNS = ['id', 'name', 'hex', 'other_names', 'deleted_at'] as const;

type NamedRow = Pick<Selectable<NamedColoursTable>, (typeof NAMED_COLUMNS)[number]>;

function namedOf(row: NamedRow, filamentIds: string[]): StoredColour {
  return {
    id: row.id,
    name: row.name,
    hex: row.hex,
    otherNames: row.other_names,
    filamentIds,
    deleted: row.deleted_at !== null,
  };
}

export interface NewFilamentProfile {
  name: string;
  printerProfileId: string;
  material: string;
}

export interface FilamentProfileListOptions {
  printerProfileId?: string;
  /** Compared trimmed and without regard to case. */
  material?: string;
  /** Part of the preset name, without regard to case. */
  search?: string;
}

/** Where a filament profile is used: the plate versions with a slot of it, and their plates. */
export interface FilamentProfileUsage {
  plateVersions: number;
  plates: Array<{ id: string; name: string }>;
}

/** A filament profile that plate versions use cannot be deleted; `usage` says where. */
export class FilamentProfileInUseError extends CatalogRuleError {
  readonly usage: FilamentProfileUsage;

  constructor(name: string, usage: FilamentProfileUsage) {
    super('in_use', `${name} is used by ${usage.plateVersions} plate version(s)`);
    this.usage = usage;
  }
}

type Db = Kysely<Database> | Transaction<Database>;

/**
 * Refuses with `name_taken` a word that a named colour other than `ownId` has as its name or other
 * name, in any case. Writers of named colours take turns, so two of them cannot both take a word.
 */
async function colourWordsFreeOrThrow(
  trx: Transaction<Database>,
  ownId: string | null,
  words: readonly string[],
): Promise<void> {
  await sql`lock table named_colours in share row exclusive mode`.execute(trx);
  const rows = await trx
    .selectFrom('named_colours')
    .select(['id', 'name', 'other_names'])
    .where('deleted_at', 'is', null)
    .execute();
  wordsFreeOrThrow(
    rows.map((row) => ({ id: row.id, name: row.name, words: [row.name, ...row.other_names] })),
    ownId,
    words,
  );
}

/** Spoolman ids in number order, so filament 9 comes before filament 10. */
export function byId(a: string, b: string): number {
  return Number(a) - Number(b) || a.localeCompare(b);
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * The two filament maps of M2a spec 2.4: named colours with their Spoolman filaments, and filament
 * profiles per printer profile with the filaments linked to them.
 */
export class ColourRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The named colours by name; with `deleted`, those a person deleted too. */
  async listNamed(options: { deleted?: boolean } = {}): Promise<StoredColour[]> {
    let query = this.#db.selectFrom('named_colours').select(NAMED_COLUMNS);
    if (options.deleted !== true) query = query.where('deleted_at', 'is', null);
    const rows = await query.orderBy(sql`lower(name)`).orderBy('id').execute();
    const filaments = await this.namedFilaments();
    return rows.map((row) => namedOf(row, filaments.get(row.id) ?? []));
  }

  /**
   * Refuses, with `name_taken`, a name or other name that another named colour has as its name or
   * other name, in any case. One a person deleted comes back when its name is given again, without its
   * filaments, so the orders that asked for it name it as before.
   */
  async createNamed(input: NewNamedColour): Promise<StoredColour> {
    return this.#db.transaction().execute(async (trx) => {
      const otherNames = cleanWords(input.name, input.otherNames ?? []);
      await colourWordsFreeOrThrow(trx, null, [input.name, ...otherNames]);
      const deleted = await trx
        .selectFrom('named_colours')
        .select(['id', 'name'])
        .where('deleted_at', 'is not', null)
        .orderBy('deleted_at', 'desc')
        .execute();
      const back = deleted.find((colour) => wordKey(colour.name) === wordKey(input.name));
      const values = { name: input.name, hex: input.hex, other_names: otherNames };
      const row = await uniqueNameOrThrow('named_colours_name_unique', input.name, () =>
        back === undefined
          ? trx
              .insertInto('named_colours')
              .values(values)
              .returning(NAMED_COLUMNS)
              .executeTakeFirstOrThrow()
          : trx
              .updateTable('named_colours')
              .set({ ...values, deleted_at: null })
              .where('id', '=', back.id)
              .returning(NAMED_COLUMNS)
              .executeTakeFirstOrThrow(),
      );
      return namedOf(row, []);
    });
  }

  /** Changes a named colour's name, display hex or other names; fields left out stay. */
  async renameNamed(id: string, changes: Partial<NewNamedColour>): Promise<StoredColour> {
    return this.#db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('named_colours')
        .select(['name', 'other_names'])
        .where('id', '=', id)
        .where('deleted_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (current === undefined) throw new CatalogRuleError('not_found', 'No such named colour');
      const name = changes.name ?? current.name;
      const otherNames = cleanWords(name, changes.otherNames ?? current.other_names);
      await colourWordsFreeOrThrow(trx, id, [name, ...otherNames]);
      await uniqueNameOrThrow('named_colours_name_unique', name, () =>
        trx
          .updateTable('named_colours')
          .set({
            name,
            other_names: otherNames,
            ...(changes.hex === undefined ? {} : { hex: changes.hex }),
          })
          .where('id', '=', id)
          .execute(),
      );
      return this.#namedOrThrow(trx, id);
    });
  }

  /**
   * Deletes a named colour with its links. One that an order or a queue row still in work names is
   * refused with `in_use` (plan R20); finished ones go on showing its name.
   */
  async deleteNamed(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const colour = await trx
        .selectFrom('named_colours')
        .select(['id', 'name'])
        .where('id', '=', id)
        .where('deleted_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (colour === undefined) throw new CatalogRuleError('not_found', 'No such named colour');
      await notNamedOrThrow(trx, 'colour', colour);
      await trx.deleteFrom('colour_filaments').where('named_colour_id', '=', id).execute();
      await trx
        .updateTable('named_colours')
        .set({ deleted_at: sql`now()` })
        .where('id', '=', id)
        .execute();
    });
  }

  /**
   * Gives a filament this named colour, taking it from any other (a filament has at most one).
   * `filaments` is the farm's Spoolman list: an unknown filament is refused with
   * `unknown_filament`, and a filament whose combination of colours differs from the colour's other
   * filaments with `mixed_combination` (plan R21). Other filaments the list lacks are not judged.
   */
  async linkFilament(
    filamentId: string,
    namedColourId: string,
    filaments: ReadonlyMap<string, SpoolmanFilament>,
  ): Promise<StoredColour> {
    return this.#db.transaction().execute(async (trx) => {
      const colour = await trx
        .selectFrom('named_colours')
        .select(['id', 'name'])
        .where('id', '=', namedColourId)
        .where('deleted_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (colour === undefined) throw new CatalogRuleError('not_found', 'No such named colour');
      const filament = filaments.get(filamentId);
      if (filament === undefined) {
        throw new CatalogRuleError('unknown_filament', `Spoolman has no filament ${filamentId}`);
      }
      const combination = combinationOf(filament);
      const others = await trx
        .selectFrom('colour_filaments')
        .select('filament_id')
        .where('named_colour_id', '=', namedColourId)
        .where('filament_id', '!=', filamentId)
        .execute();
      const clash = others
        .map((row) => filaments.get(row.filament_id))
        .find((other) => other !== undefined && combinationOf(other) !== combination);
      if (clash !== undefined) {
        throw new CatalogRuleError(
          'mixed_combination',
          `${colour.name} holds filaments such as ${clash.name} whose colours differ in kind or combination from ${filament.name}`,
        );
      }
      await trx
        .insertInto('colour_filaments')
        .values({ filament_id: filamentId, named_colour_id: namedColourId })
        .onConflict((oc) =>
          oc.column('filament_id').doUpdateSet({ named_colour_id: namedColourId }),
        )
        .execute();
      return this.#namedOrThrow(trx, namedColourId);
    });
  }

  /** Takes the filament out of the named colour; nothing happens when it was not in it. */
  async unlinkFilament(filamentId: string, namedColourId: string): Promise<StoredColour> {
    await this.#db
      .deleteFrom('colour_filaments')
      .where('filament_id', '=', filamentId)
      .where('named_colour_id', '=', namedColourId)
      .execute();
    return this.#namedOrThrow(this.#db, namedColourId);
  }

  /** The filaments of every named colour that has any, by named colour id. */
  async namedFilaments(): Promise<Map<string, string[]>> {
    const rows = await this.#db
      .selectFrom('colour_filaments')
      .select(['named_colour_id', 'filament_id'])
      .execute();
    const map = new Map<string, string[]>();
    for (const row of rows) {
      const list = map.get(row.named_colour_id) ?? [];
      list.push(row.filament_id);
      map.set(row.named_colour_id, list);
    }
    for (const list of map.values()) list.sort(byId);
    return map;
  }

  async listProfiles(options: FilamentProfileListOptions = {}): Promise<FilamentProfile[]> {
    let query = this.#db
      .selectFrom('filament_profiles')
      .select(['id', 'name', 'printer_profile_id', 'material']);
    if (options.printerProfileId !== undefined) {
      query = query.where('printer_profile_id', '=', options.printerProfileId);
    }
    if (options.material !== undefined) {
      query = query.where(sql<string>`lower(trim(material))`, '=', materialKey(options.material));
    }
    if (options.search !== undefined && options.search.trim() !== '') {
      query = query.where('name', 'ilike', `%${escapeLike(options.search.trim())}%`);
    }
    const rows = await query.orderBy('name').orderBy('id').execute();
    const links = await this.profileLinks();
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      printerProfileId: row.printer_profile_id,
      material: row.material,
      filamentIds: links.get(row.id) ?? [],
    }));
  }

  async getProfile(id: string): Promise<FilamentProfile | null> {
    return this.#profile(this.#db, id);
  }

  /**
   * Creates a filament profile, or returns the one with the same name for the same printer profile
   * (plan R30), so it can be called for every file. That one with another material is refused with
   * `material_mismatch`; an unknown printer profile with `unknown_printer_profile`.
   */
  async createProfile(input: NewFilamentProfile): Promise<FilamentProfile> {
    return this.#db.transaction().execute(async (trx) => {
      const printerProfile = await trx
        .selectFrom('printer_profiles')
        .select('id')
        .where('id', '=', input.printerProfileId)
        .forShare()
        .executeTakeFirst();
      if (printerProfile === undefined) {
        throw new CatalogRuleError('unknown_printer_profile', 'No such printer profile');
      }
      await trx
        .insertInto('filament_profiles')
        .values({
          name: input.name,
          printer_profile_id: input.printerProfileId,
          material: input.material.trim(),
        })
        .onConflict((oc) => oc.columns(['name', 'printer_profile_id']).doNothing())
        .execute();
      const row = await trx
        .selectFrom('filament_profiles')
        .select(['id', 'material'])
        .where('name', '=', input.name)
        .where('printer_profile_id', '=', input.printerProfileId)
        .executeTakeFirstOrThrow();
      if (materialKey(row.material) !== materialKey(input.material)) {
        throw new CatalogRuleError(
          'material_mismatch',
          `${input.name} is a ${row.material} profile for this printer profile, not ${input.material}`,
        );
      }
      return this.#profileOrThrow(trx, row.id);
    });
  }

  /**
   * Deletes a filament profile with its filament links. One that a plate version's slot uses is
   * refused with `FilamentProfileInUseError`, which says which plates; an unknown one with
   * `not_found`.
   */
  async deleteProfile(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const profile = await trx
        .selectFrom('filament_profiles')
        .select('name')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (profile === undefined)
        throw new CatalogRuleError('not_found', 'No such filament profile');
      const used = await trx
        .selectFrom('plate_version_slots')
        .innerJoin('plate_versions', 'plate_versions.id', 'plate_version_slots.version_id')
        .innerJoin('plates', 'plates.id', 'plate_versions.plate_id')
        .select([
          'plate_versions.id as versionId',
          'plates.id as plateId',
          'plates.name as plateName',
        ])
        .where('plate_version_slots.filament_profile_id', '=', id)
        .orderBy('plates.name')
        .orderBy('plates.id')
        .execute();
      if (used.length > 0) {
        const plates = new Map(used.map((row) => [row.plateId, row.plateName]));
        throw new FilamentProfileInUseError(profile.name, {
          plateVersions: new Set(used.map((row) => row.versionId)).size,
          plates: [...plates].map(([plateId, name]) => ({ id: plateId, name })),
        });
      }
      await trx.deleteFrom('filament_profiles').where('id', '=', id).execute();
    });
  }

  /** Links filaments to a profile; ones already linked stay as they are. */
  async linkProfile(profileId: string, filamentIds: string[]): Promise<FilamentProfile> {
    return this.#db.transaction().execute(async (trx) => {
      await this.#profileOrThrow(trx, profileId);
      if (filamentIds.length > 0) {
        await trx
          .insertInto('filament_profile_filaments')
          .values(
            [...new Set(filamentIds)].map((id) => ({ profile_id: profileId, filament_id: id })),
          )
          .onConflict((oc) => oc.columns(['profile_id', 'filament_id']).doNothing())
          .execute();
      }
      return this.#profileOrThrow(trx, profileId);
    });
  }

  async unlinkProfile(profileId: string, filamentId: string): Promise<FilamentProfile> {
    await this.#db
      .deleteFrom('filament_profile_filaments')
      .where('profile_id', '=', profileId)
      .where('filament_id', '=', filamentId)
      .execute();
    return this.#profileOrThrow(this.#db, profileId);
  }

  /**
   * The links to propose for every profile that has none, by profile id: those of the closest
   * earlier profile (`suggestLinks`). A profile without a close one is absent.
   */
  async linkSuggestions(): Promise<Map<string, LinkSuggestion>> {
    const rows = await this.#db
      .selectFrom('filament_profiles')
      .select(['id', 'name', 'printer_profile_id', 'material', 'created_at'])
      .orderBy('id')
      .execute();
    const links = await this.profileLinks();
    const profiles = rows.map((row) => ({
      id: row.id,
      name: row.name,
      printerProfileId: row.printer_profile_id,
      material: row.material,
      filamentIds: links.get(row.id) ?? [],
      createdAt: row.created_at,
    }));
    const suggestions = new Map<string, LinkSuggestion>();
    for (const profile of profiles) {
      if (profile.filamentIds.length > 0) continue;
      const suggestion = suggestLinks(profile, profiles);
      if (suggestion !== null) suggestions.set(profile.id, suggestion);
    }
    return suggestions;
  }

  /** The linked filaments of every profile that has any, by profile id. */
  async profileLinks(): Promise<Map<string, string[]>> {
    return this.#links(this.#db);
  }

  async #links(db: Db, profileId?: string): Promise<Map<string, string[]>> {
    let query = db.selectFrom('filament_profile_filaments').select(['profile_id', 'filament_id']);
    if (profileId !== undefined) query = query.where('profile_id', '=', profileId);
    const map = new Map<string, string[]>();
    for (const row of await query.execute()) {
      const list = map.get(row.profile_id) ?? [];
      list.push(row.filament_id);
      map.set(row.profile_id, list);
    }
    for (const list of map.values()) list.sort(byId);
    return map;
  }

  async #profile(db: Db, id: string): Promise<FilamentProfile | null> {
    const row = await db
      .selectFrom('filament_profiles')
      .select(['id', 'name', 'printer_profile_id', 'material'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) return null;
    return {
      id: row.id,
      name: row.name,
      printerProfileId: row.printer_profile_id,
      material: row.material,
      filamentIds: (await this.#links(db, id)).get(id) ?? [],
    };
  }

  async #profileOrThrow(db: Db, id: string): Promise<FilamentProfile> {
    const profile = await this.#profile(db, id);
    if (profile === null) throw new CatalogRuleError('not_found', 'No such filament profile');
    return profile;
  }

  async #namedOrThrow(db: Db, id: string): Promise<StoredColour> {
    const row = await db
      .selectFrom('named_colours')
      .select(NAMED_COLUMNS)
      .where('id', '=', id)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (row === undefined) throw new CatalogRuleError('not_found', 'No such named colour');
    const filaments = await db
      .selectFrom('colour_filaments')
      .select('filament_id')
      .where('named_colour_id', '=', id)
      .execute();
    return namedOf(row, filaments.map((f) => f.filament_id).sort(byId));
  }
}
