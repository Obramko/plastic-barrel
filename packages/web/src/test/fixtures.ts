import type { Me, Notification, Place, PrinterView, VisitPlan } from '../app/api.ts';

/** The time the web tests run at; views built here are as the server sent them at this moment. */
export const TEST_NOW = new Date('2026-10-26T23:43:00Z');

export const CAT_TOWER_ID = '00000000-0000-4000-8000-0000000000c1';

/** A rack of three rows and four columns, where the default printer stands at A1. */
export function place(overrides: Partial<Place> = {}): Place {
  return {
    id: CAT_TOWER_ID,
    name: 'Cat tower',
    kind: 'rack',
    rows: 3,
    columns: 4,
    sort: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

/** A printer's place: a cell of the cat tower. */
export function cell(row: number, column: number): PrinterView['place'] {
  return { id: CAT_TOWER_ID, name: 'Cat tower', row, column };
}

export function printer(overrides: Partial<PrinterView> = {}): PrinterView {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Mittens',
    tags: ['small-bed'],
    place: cell(0, 0),
    mode: 'auto',
    needsCheck: null,
    state: 'idle',
    snapshot: {
      connection: 'online',
      klippy: 'ready',
      stateMessage: null,
      job: {
        state: 'standby',
        filename: null,
        progress: null,
        printDurationS: null,
        estimatedTotalS: null,
      },
      heaters: [],
    },
    capabilities: [],
    remainingS: null,
    endsAt: null,
    waitingSince: null,
    ...overrides,
  };
}

/** A printer that runs a print with `remainingS` seconds to go. */
export function printing(overrides: Partial<PrinterView> = {}, remainingS = 540): PrinterView {
  const base = printer(overrides);
  return {
    ...base,
    state: 'printing',
    snapshot: {
      ...base.snapshot,
      job: {
        state: 'printing',
        filename: 'laser-mouse_x6.gcode',
        progress: 0.62,
        printDurationS: 3600,
        estimatedTotalS: 3600 + remainingS,
      },
    },
    remainingS,
    endsAt: new Date(TEST_NOW.getTime() + remainingS * 1000).toISOString(),
    ...overrides,
  };
}

export function visitPlan(overrides: Partial<VisitPlan> = {}): VisitPlan {
  return {
    next: null,
    after: null,
    toleranceMin: 20,
    intervalMin: 0,
    idleAllowance: 0,
    idleWithinAllowance: [],
    lastVisitAt: null,
    ...overrides,
  };
}

export function me(overrides: Partial<Me> = {}): Me {
  return {
    id: '00000000-0000-4000-8000-0000000000aa',
    username: 'whiskers',
    roles: ['operator'],
    permissions: ['notifications.view', 'printers.operate', 'printers.view'],
    ...overrides,
  };
}

export function notification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: '00000000-0000-4000-8000-0000000000b1',
    kind: 'print_finished',
    printerId: '00000000-0000-4000-8000-000000000001',
    printerName: 'Mittens',
    reason: null,
    createdAt: '2026-10-26T23:10:00.000Z',
    readAt: null,
    ...overrides,
  };
}

/** A fetch that answers each request with what `handler` returns for its method and path. */
export function fakeFetch(
  handler: (
    method: string,
    path: string,
    body: unknown,
    query: URLSearchParams,
  ) => { status: number; body?: unknown },
): typeof fetch & { calls: { method: string; path: string; body: unknown }[] } {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const text = await request.text();
    const body: unknown = text === '' ? undefined : JSON.parse(text);
    const url = new URL(request.url);
    const path = url.pathname;
    calls.push({ method: request.method, path, body });
    const answer = handler(request.method, path, body, url.searchParams);
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return Object.assign(fn, { calls });
}
