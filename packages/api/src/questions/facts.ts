import {
  type AccessPart,
  addDays,
  type CatalogInput,
  catalogText,
  FARM_TOPICS,
  type FactContext,
  type FarmTopic,
  HISTORY_DAYS,
  type HistoryInput,
  historyText,
  localDate,
  localToInstant,
  type OrdersInput,
  ordersText,
  type PeopleInput,
  type PrintersInput,
  peopleText,
  printerLine,
  printersText,
  type QueueFacts,
  type QueuesInput,
  queuesText,
  type SpoolsInput,
  spoolsText,
} from '@plastic-barrel/core';
import type { AccountRepository, FarmActionRepository } from '@plastic-barrel/db';
import type { Principal, RouteEntry } from '../auth/plugin.ts';
import type { ReadAs } from '../read-as.ts';

export interface FactsDeps {
  readAs: ReadAs;
  farmActions: Pick<FarmActionRepository, 'since'>;
  accounts: Pick<AccountRepository, 'listUsers'>;
}

/** Who asks, and what of the farm the answer may be about. */
export interface FactsFor {
  person: Principal;
  ctx: FactContext;
  /** The one location the chat follows; null for the whole farm. */
  locationId: string | null;
  signal: AbortSignal;
  /** Names the customers of orders. Unset for the farm's own AI, which is told none. */
  customers?: boolean;
  /** Hears of a read that failed and left something out, so that the answer can say so. */
  missed?: (url: string) => void;
}

/** The route each topic stands on: who may read it may ask about the topic. */
const TOPIC_ROUTES: Record<FarmTopic, string> = {
  printers: '/api/printers',
  people: '/api/visits/forecast',
  orders: '/api/orders',
  queues: '/api/locations/:id/queues',
  spools: '/api/spools',
  catalog: '/api/plates',
  history: '/api/print-runs',
};

const TITLES: Record<FarmTopic, string> = {
  printers: 'Printers now',
  people: 'People at the farm and visits',
  orders: 'Active orders',
  queues: 'Print queues',
  spools: 'Filament in stock',
  catalog: 'Parts, products and plates',
  history: `Prints of the last ${HISTORY_DAYS} days`,
};

/** The topics a person with these permissions may ask about. */
export function offeredTopics(
  routes: readonly RouteEntry[],
  permissions: ReadonlySet<string>,
): FarmTopic[] {
  return FARM_TOPICS.map(({ id }) => id).filter((topic) => {
    const route = routes.find((one) => one.method === 'GET' && one.url === TOPIC_ROUTES[topic]);
    const needs = route?.permission;
    if (needs === undefined || needs === null) return false;
    if (needs === 'authenticated') return true;
    return (typeof needs === 'string' ? [needs] : needs).some((one) => permissions.has(one));
  });
}

/** Stands in for facts that could not be read, or not in time. */
export const UNREAD = 'This could not be read now.';

/** A read that could not be answered: the topic then says so. */
class Unread extends Error {
  readonly status: number;

  constructor(url: string, status: number) {
    super(`${url} answered ${status}`);
    this.status = status;
  }
}

/** Queues of printers read at a time; each read counts when its queues end. */
const PRINTER_READS = 4;

class Collector {
  readonly #deps: FactsDeps;
  readonly #to: FactsFor;

  constructor(deps: FactsDeps, to: FactsFor) {
    this.#deps = deps;
    this.#to = to;
  }

  /** The body of a GET, or null when the person may not read it or it failed. */
  async #maybe<T>(url: string): Promise<T | null> {
    try {
      return await this.#read<T>(url);
    } catch (error) {
      if (!(error instanceof Unread)) throw error;
      if (error.status >= 500) this.#to.missed?.(url);
      return null;
    }
  }

  async #read<T>(url: string): Promise<T> {
    this.#to.signal.throwIfAborted();
    const { status, body } = await this.#deps.readAs(this.#to.person, url);
    if (status !== 200) throw new Unread(url, status);
    return body as T;
  }

  async #names(url: string): Promise<Map<string, string>> {
    const list = (await this.#maybe<{ id: string; name: string }[]>(url)) ?? [];
    return new Map(list.map(({ id, name }) => [id, name]));
  }

  #hides(part: AccessPart): boolean {
    return this.#to.ctx.hides?.has(part) === true;
  }

  async #locations(): Promise<{ id: string; name: string }[]> {
    const all = await this.#read<{ id: string; name: string }[]>('/api/locations');
    const { locationId } = this.#to;
    return locationId === null ? all : all.filter(({ id }) => id === locationId);
  }

  async printersInput(): Promise<PrintersInput> {
    const [all, runs, mode, next, hold, blocks] = await Promise.all([
      this.#read<PrintersInput['printers']>('/api/printers'),
      this.#maybe<PrintersInput['runs']>('/api/print-runs?open=true'),
      this.#maybe<NonNullable<PrintersInput['mode']>>('/api/scheduler/mode'),
      this.#maybe<{ decisions: PrintersInput['next'] }>('/api/scheduler/next'),
      this.#maybe<{ hold: PrintersInput['hold'] }>('/api/hold'),
      this.#maybe<{ printers: (PrintersInput['blocked'][number] & { id: string })[] }>(
        '/api/print-blocks',
      ),
    ]);
    const { locationId } = this.#to;
    const printers = all.filter((p) => locationId === null || p.location.id === locationId);
    const here = new Set(printers.map(({ id }) => id));
    return {
      printers,
      runs: runs ?? [],
      mode,
      next: next?.decisions ?? [],
      hold: hold?.hold ?? null,
      blocked: (blocks?.printers ?? []).filter(({ id }) => here.has(id)),
    };
  }

  async #presence(locationId: string): Promise<PeopleInput['locations'][number]['presence']> {
    if (this.#hides('people')) return [];
    const { now, timeZone } = this.#to.ctx;
    const today = localDate(now, timeZone);
    const span = new URLSearchParams({
      locationId,
      from: localToInstant(today, '00:00', timeZone).toISOString(),
      to: localToInstant(addDays(today, 2), '00:00', timeZone).toISOString(),
    });
    return (await this.#maybe<never[]>(`/api/presence?${span}`)) ?? [];
  }

  async #people(): Promise<string> {
    type Forecast = {
      onHold: boolean;
      locations: {
        locationId: string;
        visits: NonNullable<PeopleInput['locations'][number]['visits']>;
      }[];
    };
    const [locations, forecast, printerNames] = await Promise.all([
      this.#locations(),
      this.#maybe<Forecast>('/api/visits/forecast'),
      this.#names('/api/printers'),
    ]);
    const people = await Promise.all(
      locations.map(async ({ id, name }) => ({
        id,
        name,
        presence: await this.#presence(id),
        visits:
          forecast === null
            ? null
            : (forecast.locations.find((one) => one.locationId === id)?.visits ?? []),
      })),
    );
    return peopleText(
      { locations: people, printerNames, onHold: forecast?.onHold ?? false },
      this.#to.ctx,
    );
  }

  async #orders(): Promise<string> {
    const [active, paused, forecast, partNames, productNames, customerNames] = await Promise.all([
      this.#read<OrdersInput['orders']>('/api/orders?state=active'),
      this.#read<OrdersInput['orders']>('/api/orders?state=paused'),
      this.#maybe<OrdersInput['forecast']>('/api/orders/forecast'),
      this.#names('/api/parts'),
      this.#names('/api/products'),
      this.#to.customers === true ? this.#names('/api/customers') : new Map<string, string>(),
    ]);
    return ordersText(
      {
        orders: [...active, ...paused],
        forecast: forecast ?? [],
        partNames,
        productNames,
        customerNames,
      },
      this.#to.ctx,
    );
  }

  async #queues(): Promise<string> {
    const [locations, printers, plateNames, partNames, orderNames, productNames, paused] =
      await Promise.all([
        this.#locations(),
        this.#maybe<{ id: string; name: string; location: { id: string } }[]>('/api/printers'),
        this.#names('/api/plates'),
        this.#names('/api/parts'),
        this.#names('/api/orders'),
        this.#names('/api/products'),
        this.#maybe<Pick<QueuesInput, 'pauses'>>('/api/pauses'),
      ]);
    const owners = await Promise.all(
      locations.map(async ({ id, name }) => ({
        name,
        kind: 'location' as 'location' | 'printer',
        queues: await this.#read<QueueFacts[]>(`/api/locations/${id}/queues`),
        presence: await this.#presence(id),
      })),
    );
    const people = new Map<string, string>();
    for (const { userId, username } of owners.flatMap(({ presence }) => presence)) {
      if (userId !== null && username !== null) people.set(userId, username);
    }
    const here = (printers ?? []).filter((p) => locations.some(({ id }) => id === p.location.id));
    const own: { name: string; kind: 'location' | 'printer'; queues: QueueFacts[] }[] = [];
    for (let i = 0; i < here.length; i += PRINTER_READS) {
      const batch = here.slice(i, i + PRINTER_READS).map(async ({ id, name }) => {
        const walk = await this.#maybe<{ own: QueueFacts[] }>(
          `/api/printers/${id}/queues?part=own`,
        );
        return { name, kind: 'printer' as const, queues: walk?.own ?? [] };
      });
      own.push(...(await Promise.all(batch)));
    }
    return queuesText(
      {
        owners: [...owners, ...own],
        plateNames,
        partNames,
        orderNames,
        people,
        productNames,
        pauses: paused?.pauses ?? [],
      },
      this.#to.ctx,
    );
  }

  async #spools(): Promise<string> {
    type Spool = SpoolsInput['spools'][number] & { printer: { id: string } | null };
    type Group = { spools: Spool[] };
    type List = { spoolman: string; total: number; linked: Group; other: Group };
    const { locationId } = this.#to;
    const [list, printers] = await Promise.all([
      this.#read<List>('/api/spools?limit=200'),
      locationId === null
        ? null
        : this.#maybe<{ id: string; location: { id: string } }[]>('/api/printers'),
    ]);
    // The stock is the whole farm's; which printer a spool is in belongs to the printer's location.
    const here = new Set(
      (printers ?? []).filter((p) => p.location.id === locationId).map(({ id }) => id),
    );
    const spools = [...list.linked.spools, ...list.other.spools].map((spool) =>
      locationId === null || (spool.printer !== null && here.has(spool.printer.id))
        ? spool
        : { ...spool, printer: null },
    );
    return spoolsText(
      {
        spoolman: list.spoolman,
        total: list.total,
        spools,
      },
      this.#to.ctx,
    );
  }

  async #catalog(): Promise<string> {
    const [plates, parts, products, profiles] = await Promise.all([
      this.#read<CatalogInput['plates']>('/api/plates?archived=false'),
      this.#read<CatalogInput['parts']>('/api/parts?archived=false'),
      this.#maybe<CatalogInput['products']>('/api/products?archived=false'),
      this.#maybe<CatalogInput['profiles']>('/api/filament-profiles'),
    ]);
    return catalogText(
      { plates, parts, products: products ?? [], profiles: profiles ?? [] },
      this.#to.ctx,
    );
  }

  /** The prints of the last days, of one printer when `printerId` names it. */
  async historyInput(printerId: string | null = null): Promise<HistoryInput> {
    const limit = 200;
    const from = new Date(this.#to.ctx.now.getTime() - HISTORY_DAYS * 86_400_000);
    const of = printerId === null ? '' : `&printerId=${printerId}`;
    type Runs = (HistoryInput['runs'][number] & { printerId: string | null })[];
    const [all, partNames, printers, locations, users] = await Promise.all([
      this.#read<Runs>(`/api/print-runs?limit=${limit}${of}`),
      this.#names('/api/parts'),
      this.#maybe<{ id: string; location: { id: string } }[]>('/api/printers'),
      this.#maybe<{ id: string }[]>('/api/locations'),
      this.#deps.accounts.listUsers(),
    ]);
    const { locationId } = this.#to;
    const here = new Set(
      (printers ?? []).filter((p) => p.location.id === locationId).map(({ id }) => id),
    );
    const runs =
      locationId === null
        ? all
        : all.filter((run) => run.printerId !== null && here.has(run.printerId));
    // Who may see the printers hears who cleared a plate, as the farm's group messages say it.
    const asked = (locations ?? []).filter(({ id }) => locationId === null || id === locationId);
    const actions = await Promise.all(
      asked.map(({ id }) => this.#deps.farmActions.since(id, from)),
    );
    const usernames = new Map(users.map(({ id, username }) => [id, username]));
    return {
      runs,
      cut: all.length === limit && new Date(all.at(-1)?.createdAt ?? 0) > from,
      cleared: actions
        .flat()
        .filter((action) => action.kind === 'plate_cleared')
        .filter((action) => printerId === null || action.printerId === printerId)
        .map(({ runId, userId, at }) => ({
          runId,
          by: userId === null ? null : (usernames.get(userId) ?? null),
          at,
        })),
      partNames,
    };
  }

  async text(topic: FarmTopic): Promise<string> {
    switch (topic) {
      case 'printers':
        return printersText(await this.printersInput(), this.#to.ctx);
      case 'people':
        return this.#people();
      case 'orders':
        return this.#orders();
      case 'queues':
        return this.#queues();
      case 'spools':
        return this.#spools();
      case 'catalog':
        return this.#catalog();
      case 'history':
        return historyText(await this.historyInput(), this.#to.ctx);
    }
  }
}

/** What the farm knows on one topic; it throws when that cannot be read, or not in time. */
export function topicFacts(deps: FactsDeps, to: FactsFor, topic: FarmTopic): Promise<string> {
  return within(to.signal, new Collector(deps, to).text(topic));
}

/** Waits for `work`, but no longer than `signal` lasts. */
export async function within<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  // Nobody waits for work that is given up, and an unhandled rejection would stop the server.
  work.catch(() => {});
  signal.throwIfAborted();
  let stop = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

export interface CollectedText {
  title: string;
  text: string;
}

/**
 * What the farm knows on each topic, read as the person who asks. A topic that cannot be read, or not
 * in time, says so and the others stay.
 */
export function collectFacts(
  deps: FactsDeps,
  to: FactsFor,
  topics: readonly FarmTopic[],
  onError: (error: unknown, topic: string) => void,
): Promise<CollectedText[]> {
  const collector = new Collector(deps, to);
  return Promise.all(
    topics.map(async (topic) => {
      try {
        return { title: TITLES[topic], text: await within(to.signal, collector.text(topic)) };
      } catch (error) {
        onError(error, topic);
        return { title: TITLES[topic], text: UNREAD };
      }
    }),
  );
}

/** A printer or a print a question is asked about. */
export interface QuestionSubject {
  type: 'printer' | 'print_run';
  id: string;
}

/**
 * The facts about a question's subject: one line for the request that sorts the question, and texts
 * for the one that answers it. Null when the person may not see the subject or it does not exist.
 */
export type SubjectFacts = (
  to: FactsFor & { subject: QuestionSubject },
) => Promise<{ summary: string; blocks: CollectedText[] } | null>;

/** The subject as the farm's topics know it: the printer now and its prints of the last days. */
export function subjectFacts(deps: FactsDeps): SubjectFacts {
  return async (to) => {
    const { subject, person, signal } = to;
    const collector = new Collector(deps, to);
    let printerId = subject.id;
    let print = '';
    if (subject.type === 'print_run') {
      const { status, body } = await within(
        signal,
        deps.readAs(person, `/api/print-runs/${subject.id}`),
      );
      const run = body as { printerId: string | null; plate: { name: string } | null } | null;
      if (status !== 200 || run === null || run.printerId === null) return null;
      printerId = run.printerId;
      print = `the print of ${run.plate === null ? 'a file without a plate' : `"${run.plate.name}"`} on `;
    }
    const input = await within(signal, collector.printersInput()).catch((error: unknown) => {
      if (error instanceof Unread && error.status === 403) return null;
      throw error;
    });
    if (input === null) return null;
    const printer = input.printers.find(({ id }) => id === printerId);
    if (printer === undefined) return null;
    const now = {
      title: `Printer ${printer.name} now`,
      text: printerLine(printer, input, to.ctx),
    };
    const summary = `${print}printer ${printer.name}`;
    if (to.ctx.hides?.has('production') === true) return { summary, blocks: [now] };
    const history = await within(signal, collector.historyInput(printerId));
    return {
      summary,
      blocks: [now, { title: `Prints on ${printer.name}`, text: historyText(history, to.ctx) }],
    };
  };
}
