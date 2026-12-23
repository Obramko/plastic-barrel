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
  };
  endsAt: string | null;
}

/** An open run from `GET /api/print-runs?open=true`. */
export interface BookRun {
  id: string;
  printerId: string | null;
  plate: { name: string } | null;
  path: string | null;
  state: string;
  pauseChange: unknown;
}

/** An entry of a printer's log. */
export interface BookLogEntry {
  condition: string;
  failed: boolean;
  message: string | null;
  raisedAt: string;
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

  printers(): Promise<BookPrinter[]> {
    return this.read('/api/printers');
  }

  openRuns(): Promise<BookRun[]> {
    return this.read('/api/print-runs?open=true');
  }

  log(printerId: string): Promise<BookLogEntry[]> {
    return this.read(`/api/printers/${printerId}/log`);
  }
}
