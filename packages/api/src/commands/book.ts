import type { ColourRule, QueuePreset } from '@plastic-barrel/core';

/** A read of the farm that this person may not have, or that failed. */
export class BookUnread extends Error {
  readonly status: number;

  constructor(url: string, status: number) {
    super(`${url} answered ${status}`);
    this.name = 'BookUnread';
    this.status = status;
  }
}

/** What commands need of a printer from `GET /api/printers`. */
export interface BookPrinter {
  id: string;
  name: string;
  location: { id: string; name: string };
  needsCheck: { reason: string } | null;
  snapshot: {
    connection: string;
    klippy: string | null;
    job: { state: string; filename: string | null };
    heaters: { id: string; target: number }[];
    activeTool?: number | null;
  };
  endsAt: string | null;
  /** When the pause it is in began. */
  pausedSince?: string | null;
  /** The pass under way of a file that repeats its plate; `planned` is null while it is open. */
  passes?: { number: number; planned: number | null } | null;
  mode: 'auto' | 'manual' | 'out_of_service';
  spool: BookLoaded | null;
  /** What each head holds, on a printer that keeps a spool for each. */
  tools?: { tool: number; spool: BookLoaded | null }[];
  /** The guided filament change under way. */
  filamentChange?: object | null;
}

/** The filament on a printer or a head; the ids are null when it was entered by hand. */
export interface BookLoaded {
  id: string | null;
  filamentId: string | null;
  material: string;
  filamentName: string | null;
}

/** A filament of the farm's Spoolman. */
export interface BookFilament extends BookNamed {
  vendor: string | null;
  material: string;
  namedColour: BookNamed | null;
}

/** A spool as `GET /api/spools` lists it. */
export interface BookSpool {
  id: string;
  filament: { id: string; name: string };
  remainingG: number | null;
  state: 'new' | 'started';
  /** The printer it is on; `printing` while that one heats, prints or is paused. */
  printer: { id: string; name: string; printing: boolean } | null;
}

/** What loading and unloading need of `GET /api/printers/{id}/control`. */
export interface BookControl {
  /** Why the printer does not take an action now, by the action; null when it does. */
  actions: Record<string, string | null>;
  bindings: Record<string, { toolParam: string | null; present: boolean } | null>;
  /** The nozzle temperature of the last print on each head. */
  spoolTempsC: Record<string, number>;
  tools: number;
}

/** An open run from `GET /api/print-runs?open=true`. */
export interface BookRun {
  id: string;
  printerId: string | null;
  plate: { name: string } | null;
  path: string | null;
  state: string;
  pauseChange: unknown;
  /** Each pass of a file that repeats its plate is a run of its own; the id is the same for all. */
  loop?: { id: string } | null;
}

/** An entry of a printer's log. */
export interface BookLogEntry {
  condition: string;
  failed: boolean;
  message: string | null;
  raisedAt: string;
}

export interface BookNamed {
  id: string;
  name: string;
}

export interface BookPart extends BookNamed {
  roles: { id: string; name: string; position: number }[];
}

export interface BookPlate extends BookNamed {
  service: boolean;
  currentVersionId: string | null;
  versions: { id: string; yields: Record<string, number> }[];
}

export interface BookQueue {
  id: string;
  owner: { kind: 'location' | 'printer'; id: string };
  preset: QueuePreset | null;
  name: string | null;
  rows: BookRow[];
}

export interface BookRow {
  id: string;
  orderId: string | null;
  group: number;
  plateIds: string[];
  targets: Record<string, number | null>;
  progress: Record<string, { made: number; printing: number }>;
  done: boolean;
}

export type OrderState = 'active' | 'paused' | 'done' | 'cancelled';

export interface BookOrder extends BookNamed {
  state: OrderState;
  /** When the pause it is in began. */
  pausedAt?: string | null;
  createdAt: string;
  parts: { partId: string; rules: ColourRule[] }[];
  needs: {
    partId: string;
    required: number;
    margin: number;
    made: number;
    left: number;
    queues: {
      queueId: string;
      rowId: string;
      preset: QueuePreset | null;
      name: string | null;
      cap: number | null;
    }[];
  }[];
}

export interface BookColour extends BookNamed {
  otherNames: string[];
  deleted: boolean;
}

export interface BookPause {
  kind: 'queue' | 'row' | 'part' | 'product';
  targetId: string;
  until: string | null;
  at: string;
}

/**
 * The farm as the person sees it, through the app's own routes. It lasts for one step of a command, so
 * each route is read at most once and every rule of that step sees the same farm.
 */
export class FarmBook {
  readonly #get: (url: string) => Promise<{ status: number; body: unknown }>;
  readonly #read = new Map<string, Promise<unknown>>();

  constructor(get: (url: string) => Promise<{ status: number; body: unknown }>) {
    this.#get = get;
  }

  read<T>(url: string): Promise<T> {
    let reading = this.#read.get(url);
    if (reading === undefined) {
      reading = this.#get(url).then(({ status, body }) => {
        if (status !== 200) throw new BookUnread(url, status);
        return body;
      });
      this.#read.set(url, reading);
    }
    return reading as Promise<T>;
  }

  /** What a route lists, or nothing when this person may not read it. */
  async maybe<T>(url: string): Promise<T[]> {
    try {
      return await this.read<T[]>(url);
    } catch (error) {
      if (error instanceof BookUnread && error.status === 403) return [];
      throw error;
    }
  }

  parts(): Promise<BookPart[]> {
    return this.read('/api/parts?archived=false');
  }

  /** The plates that can print, without the ones that only serve a printer. */
  async plates(): Promise<{ id: string; name: string; yields: Record<string, number> }[]> {
    const all = await this.read<BookPlate[]>('/api/plates?archived=false');
    return all.flatMap(({ id, name, service, currentVersionId, versions }) => {
      const current = versions.find((version) => version.id === currentVersionId);
      return service || current === undefined ? [] : [{ id, name, yields: current.yields }];
    });
  }

  products(): Promise<BookNamed[]> {
    return this.maybe('/api/products?archived=false');
  }

  async pauses(): Promise<BookPause[]> {
    return (await this.read<{ pauses: BookPause[] }>('/api/pauses')).pauses;
  }

  locations(): Promise<BookNamed[]> {
    return this.read('/api/locations');
  }

  queuesAt(locationId: string): Promise<BookQueue[]> {
    return this.maybe(`/api/locations/${locationId}/queues`);
  }

  async queuesOn(printerId: string): Promise<BookQueue[]> {
    return (await this.read<{ own: BookQueue[] }>(`/api/printers/${printerId}/queues`)).own;
  }

  orders(state: OrderState): Promise<BookOrder[]> {
    return this.maybe(`/api/orders?state=${state}`);
  }

  async colours(): Promise<BookColour[]> {
    return (await this.maybe<BookColour>('/api/named-colours')).filter(({ deleted }) => !deleted);
  }

  /** The materials of the filament profiles, each once. */
  async materials(): Promise<string[]> {
    const profiles = await this.maybe<{ material: string }>('/api/filament-profiles');
    return [...new Set(profiles.map(({ material }) => material))];
  }

  /** The locations where a person is now. */
  async whereIs(userId: string | null, now: Date): Promise<Set<string>> {
    const span = new URLSearchParams({
      from: now.toISOString(),
      to: new Date(now.getTime() + 60_000).toISOString(),
    });
    const at = await Promise.all(
      (await this.locations()).map(async ({ id }) => {
        const there = await this.maybe<{ userId: string | null }>(
          `/api/presence?locationId=${id}&${span}`,
        );
        return there.some((one) => one.userId !== null && one.userId === userId) ? [id] : [];
      }),
    );
    return new Set(at.flat());
  }

  printers(): Promise<BookPrinter[]> {
    return this.read('/api/printers');
  }

  openRuns(): Promise<BookRun[]> {
    return this.read('/api/print-runs?open=true');
  }

  /** The filaments of the farm's Spoolman; `configured` is false without one. */
  async filaments(): Promise<{ configured: boolean; filaments: BookFilament[] }> {
    const { spoolman, filaments } = await this.read<{
      spoolman: string;
      filaments: BookFilament[];
    }>('/api/spoolman/filaments');
    return { configured: spoolman !== 'unconfigured', filaments };
  }

  /** The spools whose number, filament or colour has this text. */
  async spools(search: string): Promise<BookSpool[]> {
    const query = new URLSearchParams({ search: search.slice(0, 100), limit: '200' });
    const { linked, other } = await this.read<Record<'linked' | 'other', { spools: BookSpool[] }>>(
      `/api/spools?${query}`,
    );
    return [...linked.spools, ...other.spools];
  }

  control(printerId: string): Promise<BookControl> {
    return this.read(`/api/printers/${printerId}/control`);
  }

  log(printerId: string): Promise<BookLogEntry[]> {
    return this.read(`/api/printers/${printerId}/log`);
  }
}
