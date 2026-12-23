import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SimSpool, SimSpoolman } from './sim.ts';

/** A filament in the simulated Spoolman, with the fields of Spoolman's filament the farm reads. */
export interface SimFilament {
  id: number;
  name: string;
  /** The maker's name; null for none. */
  vendor?: string | null;
  material: string;
  /** Hex digits without `#`, as Spoolman keeps them; null for a multi-colour filament or none. */
  colourHex: string | null;
  /** The colours of a multi-colour filament in order, hex digits without `#`. */
  multiColourHexes?: string[];
  multiColourDirection?: 'coaxial' | 'longitudinal';
  /** g/cm³; 1.24 when left out. */
  density?: number;
}

/** A spool in the simulated Spoolman. */
export interface SimStockSpool {
  id: number;
  filamentId: number;
  remainingG: number;
  initialG: number;
  /** When the spool was registered, as Spoolman's ISO time. */
  registered: string;
  archived?: boolean;
  /** Grams Spoolman counted as used; `initialG - remainingG` when left out. */
  usedG?: number;
  /** Spoolman's `first_used` and `last_used` as ISO times; a fixed day when left out and used. */
  firstUsed?: string;
  lastUsed?: string;
  /** The spool's comment; left out of the answer when not given. */
  comment?: string;
}

/** What one request asked for. */
export interface SimSpoolmanRequest {
  method: string;
  path: string;
}

/**
 * A Spoolman server for tests and development: `GET /api/v1/info`, `/api/v1/filament` and
 * `/api/v1/spool` (archived spools only with `allow_archived=true`), answered from the lists it was
 * given, `/api/v1/spool/{id}`, `PATCH /api/v1/filament/{id}` for the density and
 * `PATCH /api/v1/spool/{id}` for the used weight and the archive mark. It records every request and every
 * body, can be taken down (503) and can answer every request with a redirect.
 */
export class SimSpoolmanServer {
  readonly requests: SimSpoolmanRequest[] = [];
  /** The JSON body of each request that had one, in order. */
  readonly bodies: unknown[] = [];
  readonly filaments: Map<number, SimFilament>;
  readonly spools: Map<number, SimStockSpool>;
  #server: Server | null = null;
  #down = false;
  #login: { username: string; password: string } | null = null;
  /** The Authorization header of each request, in order; null when it had none. */
  readonly authorizations: Array<string | null> = [];
  #redirect: string | null = null;
  #port = 0;

  constructor(options: {
    filaments: SimFilament[];
    spools: SimStockSpool[];
    /** Requires HTTP Basic with this login, answering 401 otherwise. */
    login?: { username: string; password: string };
  }) {
    this.#login = options.login ?? null;
    this.filaments = new Map(options.filaments.map((filament) => [filament.id, { ...filament }]));
    this.spools = new Map(options.spools.map((spool) => [spool.id, { ...spool }]));
  }

  /** Starts listening on the loopback, on `port` or a free one. */
  async start(port = 0): Promise<this> {
    const server = createServer((request, response) => {
      const path = request.url ?? '/';
      this.requests.push({ method: request.method ?? 'GET', path });
      const header = request.headers.authorization ?? null;
      this.authorizations.push(header);
      if (this.#login !== null) {
        const expected = `Basic ${Buffer.from(`${this.#login.username}:${this.#login.password}`).toString('base64')}`;
        if (header !== expected) {
          response.writeHead(401, { 'www-authenticate': 'Basic realm="Spoolman"' }).end();
          return;
        }
      }
      if (this.#redirect !== null) {
        response.writeHead(302, { location: this.#redirect }).end();
        return;
      }
      if (this.#down) {
        response.writeHead(503).end();
        return;
      }
      if (request.method === 'PATCH') {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            response.writeHead(400).end();
            return;
          }
          this.bodies.push(parsed);
          const changed = this.patch(path, parsed);
          response.writeHead(changed === undefined ? 404 : 200, {
            'content-type': 'application/json',
          });
          response.end(JSON.stringify(changed ?? { message: 'Not found' }));
        });
        return;
      }
      const body = request.method === 'GET' ? this.answer(path) : undefined;
      if (body === undefined) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ message: 'Not found' }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    this.#server = server;
    this.#port = (server.address() as AddressInfo).port;
    return this;
  }

  /** The address the farm is given, such as `http://127.0.0.1:7912`. */
  get url(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  /** Makes every request fail with 503, as a Spoolman that is down behind a proxy. */
  setDown(down: boolean): void {
    this.#down = down;
  }

  /** Answers every request with a redirect to `target`; null stops it. */
  redirectTo(target: string | null): void {
    this.#redirect = target;
  }

  /** What Spoolman answers for `GET path` of its API, or undefined for a path it does not know. */
  answer(path: string): unknown {
    const bare = path.split('?')[0] ?? path;
    if (bare === '/api/v1/info') return { version: '0.22.1', debug_mode: false };
    if (bare === '/api/v1/filament')
      return [...this.filaments.values()].map((f) => this.#filament(f));
    if (bare === '/api/v1/spool') {
      const archived =
        new URLSearchParams(path.split('?')[1] ?? '').get('allow_archived') === 'true';
      return [...this.spools.values()]
        .filter((s) => archived || s.archived !== true)
        .map((s) => this.spool(s));
    }
    const one = /^\/api\/v1\/spool\/(\d+)$/.exec(bare);
    if (one !== null) {
      const spool = this.spools.get(Number(one[1]));
      return spool === undefined ? undefined : this.spool(spool);
    }
    return undefined;
  }

  /**
   * Applies `PATCH path` with a JSON body; the changed filament or spool, or undefined for an
   * unknown one.
   */
  patch(path: string, body: unknown): unknown {
    const bare = path.split('?')[0] ?? path;
    const spoolId = /^\/api\/v1\/spool\/(\d+)$/.exec(bare);
    if (spoolId !== null) {
      const spool = this.spools.get(Number(spoolId[1]));
      if (spool === undefined) return undefined;
      const archived = (body as { archived?: unknown } | null)?.archived;
      if (typeof archived === 'boolean') spool.archived = archived;
      const used = (body as { used_weight?: unknown } | null)?.used_weight;
      if (typeof used === 'number') {
        spool.usedG = used;
        spool.remainingG = Math.max(0, spool.initialG - used);
      }
      return this.spool(spool);
    }
    const one = /^\/api\/v1\/filament\/(\d+)$/.exec(bare);
    const filament = one === null ? undefined : this.filaments.get(Number(one[1]));
    if (filament === undefined) return undefined;
    const density = (body as { density?: unknown } | null)?.density;
    if (typeof density === 'number') filament.density = density;
    return this.#filament(filament);
  }

  /**
   * The same spools as a simulated printer's Spoolman, so the printer reads them as the farm does:
   * pass it as `spoolman` to `MoonrakerSim.start`. A second server with other registration times
   * stands for another Spoolman instance.
   */
  asPrinterSpoolman(activeId: number | null): SimSpoolman {
    const spools: SimSpool[] = [...this.spools.values()].map((spool) => {
      const filament = this.filaments.get(spool.filamentId);
      return {
        id: spool.id,
        filamentId: spool.filamentId,
        material: filament?.material ?? '',
        colourHex: filament?.colourHex ?? '',
        remainingG: spool.remainingG,
        initialG: spool.initialG,
        registered: spool.registered,
        ...(spool.archived === true ? { archived: true } : {}),
        ...(filament === undefined || filament.name === '' ? {} : { filamentName: filament.name }),
        ...(filament?.vendor == null ? {} : { vendor: filament.vendor }),
        ...(filament?.multiColourHexes === undefined
          ? {}
          : {
              multiColourHexes: filament.multiColourHexes,
              multiColourDirection: filament.multiColourDirection ?? 'coaxial',
            }),
        ...(spool.comment === undefined ? {} : { comment: spool.comment }),
      };
    });
    return { spools, activeId };
  }

  /** A spool as Spoolman answers it, with its filament. */
  spool(spool: SimStockSpool): Record<string, unknown> {
    const used = spool.usedG ?? Math.max(0, spool.initialG - spool.remainingG);
    const filament = this.filaments.get(spool.filamentId);
    return {
      id: spool.id,
      registered: spool.registered,
      first_used: used > 0 ? (spool.firstUsed ?? '2026-10-20T08:00:00Z') : null,
      last_used: used > 0 ? (spool.lastUsed ?? '2026-10-20T08:00:00Z') : null,
      remaining_weight: spool.remainingG,
      initial_weight: spool.initialG,
      used_weight: used,
      archived: spool.archived === true,
      ...(spool.comment === undefined ? {} : { comment: spool.comment }),
      filament: filament === undefined ? { id: spool.filamentId } : this.#filament(filament),
    };
  }

  #filament(filament: SimFilament): Record<string, unknown> {
    return {
      id: filament.id,
      name: filament.name,
      vendor:
        filament.vendor === null || filament.vendor === undefined
          ? null
          : { id: 1, name: filament.vendor },
      material: filament.material,
      density: filament.density ?? 1.24,
      diameter: 1.75,
      ...(filament.colourHex === null ? {} : { color_hex: filament.colourHex }),
      ...(filament.multiColourHexes === undefined
        ? {}
        : {
            multi_color_hexes: filament.multiColourHexes.join(','),
            multi_color_direction: filament.multiColourDirection ?? 'coaxial',
          }),
    };
  }

  async close(): Promise<void> {
    const server = this.#server;
    if (server === null) return;
    this.#server = null;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/**
 * A farm's stock of `count` spools for tests and development: four filaments (Cat PLA Black, Cat
 * PLA Pink, Tabby PETG Grey, Plain PLA) taken in turn, spool `n` of filament `n % 4 + 1`, every
 * third spool unused and the others started.
 */
export function catSpoolStock(count: number): {
  filaments: SimFilament[];
  spools: SimStockSpool[];
} {
  const filaments: SimFilament[] = [
    { id: 1, name: 'Cat PLA Black', vendor: 'Whisker Works', material: 'PLA', colourHex: '1A1A1A' },
    { id: 2, name: 'Cat PLA Pink', vendor: 'Whisker Works', material: 'PLA', colourHex: 'FF88AA' },
    {
      id: 3,
      name: 'Tabby PETG Grey',
      vendor: 'Purr Plastics',
      material: 'PETG',
      colourHex: '888888',
    },
    { id: 4, name: 'Plain PLA', vendor: 'Whisker Works', material: 'PLA', colourHex: 'F5F5F0' },
  ];
  const spools = Array.from({ length: count }, (_, i): SimStockSpool => {
    const n = i + 1;
    return {
      id: n,
      filamentId: (n % 4) + 1,
      remainingG: n % 3 === 0 ? 1000 : 1000 - (n % 10) * 50 - 50,
      initialG: 1000,
      registered: '2026-10-01T10:00:00Z',
    };
  });
  return { filaments, spools };
}
