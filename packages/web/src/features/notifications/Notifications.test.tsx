import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Notification } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, notification } from '../../test/fixtures.ts';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

/** A stream that never gets through: every attempt closes at once. */
class RefusedSocket {
  onopen = null;
  onmessage = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  constructor() {
    setTimeout(() => this.onclose?.(new CloseEvent('close', { code: 1006 })), 0);
  }
  close() {}
}

const oreo = notification({
  id: '00000000-0000-4000-8000-0000000000c1',
  kind: 'needs_check',
  printerName: 'Oreo',
  createdAt: '2026-10-26T23:41:00.000Z',
});
const luna = notification({
  id: '00000000-0000-4000-8000-0000000000c2',
  kind: 'print_cancelled',
  printerName: 'Luna',
  createdAt: '2026-10-26T23:38:00.000Z',
});
const ginger = notification({
  id: '00000000-0000-4000-8000-0000000000c3',
  kind: 'print_finished',
  printerName: 'Ginger',
  createdAt: '2026-10-26T23:10:00.000Z',
});
/** Ginger's print, already read. */
const gingerRead = { ...ginger, readAt: '2026-10-26T23:15:00.000Z' };
const tiger = notification({
  id: '00000000-0000-4000-8000-0000000000c4',
  kind: 'printer_offline',
  printerName: 'Tiger',
  printerId: null,
  createdAt: '2026-10-25T20:16:00.000Z',
  readAt: '2026-10-25T21:00:00.000Z',
});

const MITTENS = '00000000-0000-4000-8000-000000000031';

/** Mittens failed three prints today: one row, not three. */
const mittensFailed = ['23:30', '23:20', '23:05'].map((time, index) =>
  notification({
    id: `00000000-0000-4000-8000-0000000000d${index}`,
    kind: 'print_failed',
    printerId: MITTENS,
    printerName: 'Mittens',
    createdAt: `2026-10-26T${time}:00.000Z`,
  }),
);

/** The navigation links to the notifications, in the sidebar and in the bottom bar. */
function notificationLinks(name: string | RegExp) {
  return screen.queryAllByRole('link', { name });
}

interface ServeOptions {
  timeZone?: string;
  language?: 'en' | 'uk';
  /** Answer marking as read with this status. */
  readStatus?: number;
  /** Who is signed in. */
  user?: ReturnType<typeof me>;
}

/** Newest first, ties by id, as the server sorts them. */
function newestFirst(a: Notification, b: Notification): number {
  return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
}

/**
 * A fake server for one person: it pages like the real one (`limit`, `before`), counts their unread
 * ones and marks them read as the requests say.
 */
function serve(
  start: Notification[],
  { timeZone = 'UTC', language = 'en', readStatus = 204, user = me() }: ServeOptions = {},
) {
  let list = [...start].sort(newestFirst);
  /** Closes a notification on the server, as the farm does when its state ends. */
  const close = (id: string, closedReason: Notification['closedReason']) => {
    list = list.map((n) =>
      n.id === id ? { ...n, closedAt: clock.now().toISOString(), closedReason } : n,
    );
  };
  const settings = {
    language,
    timeZone,
    visitToleranceMin: 20,
    visitIntervalMin: 0,
  };
  const fetch = fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') {
      return {
        status: 200,
        body: { farm: { ...settings, notificationGroupS: 30 }, mine: {}, effective: settings },
      };
    }
    if (path === '/api/printers') return { status: 200, body: [] };
    if (path === '/api/notifications/unread-count') {
      return { status: 200, body: { count: list.filter((n) => n.readAt === null).length } };
    }
    if (path === '/api/notifications' && method === 'GET') {
      const unread = query.get('unread') === 'true';
      const limit = Number(query.get('limit') ?? 50);
      const before = query.get('before');
      const cursor = before === null ? -1 : list.findIndex((n) => n.id === before);
      if (before !== null && cursor === -1) return { status: 200, body: [] };
      const page = list
        .slice(cursor + 1)
        .filter((n) => !unread || n.readAt === null)
        .slice(0, limit);
      return { status: 200, body: page };
    }
    if (path === '/api/notifications' && method === 'DELETE') {
      list = [];
      return { status: 204 };
    }
    if (path === '/api/notifications/read') {
      if (readStatus !== 204) return { status: readStatus, body: { error: 'Database is down' } };
      const ids = (body as { ids: string[] }).ids;
      list = list.map((n) =>
        ids.includes(n.id) ? { ...n, readAt: clock.now().toISOString() } : n,
      );
      return { status: 204 };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
  return Object.assign(fetch, { close });
}

/** Distinct ids for generated notifications. */
const idFor = (prefix: number, index: number) =>
  `00000000-0000-4000-8${prefix}00-${index.toString(16).padStart(12, '0')}`;

function renderNotifications(fetch: typeof globalThis.fetch) {
  render(
    <App
      fetch={fetch}
      clock={clock}
      history={createMemoryHistory({ initialEntries: ['/notifications'] })}
    />,
  );
}

function readCalls(fetch: ReturnType<typeof serve>) {
  return fetch.calls.filter((call) => call.path === '/api/notifications/read');
}

/** A stream the test can push messages into. */
class OpenSocket {
  static current: OpenSocket | null = null;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose = null;
  constructor() {
    OpenSocket.current = this;
    setTimeout(() => this.onopen?.(new Event('open')), 0);
  }
  send(message: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
  close() {}
}

const WHISKERS = '00000000-0000-4000-8000-000000000041';

/** Whiskers's print was finished and the plate cleared since: closed, though nobody read it. */
const whiskersCleared = notification({
  id: '00000000-0000-4000-8000-0000000000f1',
  kind: 'print_finished',
  printerId: WHISKERS,
  printerName: 'Whiskers',
  createdAt: '2026-10-26T23:20:00.000Z',
  closedAt: '2026-10-26T23:30:00.000Z',
  closedReason: 'plate_cleared',
});

/** Every reason a notification closes for, each on a printer of its own. */
const CLOSED_REASONS = [
  ['plate_cleared', 'Whiskers', 'plate cleared', 'друк знято'],
  ['print_started', 'Socks', 'a new print started', 'почався новий друк'],
  ['checked', 'Mittens', 'checked', 'перевірено'],
  ['online', 'Oreo', 'back online', 'знову на зв’язку'],
  ['warning_cleared', 'Luna', 'the warning cleared', 'попередження зникло'],
  ['hold_ended', 'Ginger', 'the clearing hold ended', 'заборона зняття закінчилася'],
  ['block_ended', 'Pumpkin', 'the print block ended', 'блокування друку закінчилося'],
  ['resumed', 'Pumpkin', 'the print resumed', 'друк продовжено'],
  ['print_ended', 'Biscuit', 'the print ended', 'друк закінчився'],
  ['print_paused', 'Nala', 'the print paused', 'друк на паузі'],
  ['printer_removed', 'Tiger', 'the printer was removed', 'принтер вилучено'],
  ['printer_archived', 'Patches', 'the printer was archived', 'принтер в архіві'],
  ['out_of_service', 'Socks', 'the printer is out of service', 'принтер не працює'],
  ['details_entered', 'Whiskers', 'the numbers were entered', 'числа внесено'],
  [
    'upload_decided',
    'Mittens',
    'the file was linked or discarded',
    'файл прив’язано або відкинуто',
  ],
  ['version_seen', 'Socks', 'someone looked at the version', 'версію переглянуто'],
  ['retried', 'Oreo', 'the file was sent again', 'файл надіслано ще раз'],
  ['spool_replaced', 'Luna', 'the spool was replaced', 'котушку замінено'],
  ['spool_kept', 'Ginger', 'the same spool is on', 'котушка та сама'],
] as const;

function closedForEveryReason() {
  return CLOSED_REASONS.map(([closedReason, printerName], index) =>
    notification({
      id: idFor(3, index),
      printerId: `00000000-0000-4000-8000-0000000000${index + 50}`,
      printerName,
      createdAt: `2026-10-26T22:${String(index).padStart(2, '0')}:00.000Z`,
      closedAt: '2026-10-26T23:00:00.000Z',
      closedReason,
    }),
  );
}

let visibility: DocumentVisibilityState = 'visible';

describe('notifications', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    activateLocale('en');
  });

  it('says above the page when the connection to the farm stays lost', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal('WebSocket', RefusedSocket);
    try {
      renderNotifications(serve([oreo]));
      const heading = await screen.findByRole('heading', { level: 1, name: 'Notifications' });
      expect(screen.queryByText(/No connection to the farm/)).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      const banner = await screen.findByText(/No connection to the farm/);
      expect(
        banner.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts new notifications first, then earlier ones by day, and links rows to printers', async () => {
    renderNotifications(serve([{ ...oreo, reason: 'first_connection' }, luna, gingerRead, tiger]));

    const list = await screen.findByRole('region', { name: 'Notification list' });
    const fresh = await within(list).findByRole('region', { name: 'New' });
    expect(fresh).toHaveTextContent('Needs a check: connected for the first time');
    expect(fresh).toHaveTextContent('Print cancelled');
    expect(fresh).not.toHaveTextContent('Ginger');
    const earlier = within(list).getByRole('region', { name: 'Earlier' });
    expect(earlier.textContent).toMatch(
      /Today.*Ginger.*Print finished, clear the plate.*Yesterday.*Tiger.*Went offline/,
    );
    expect(earlier).not.toHaveTextContent('Oreo');
    expect(within(list).getByRole('link', { name: /^Oreo/ })).toHaveAttribute(
      'href',
      `/printers/${oreo.printerId}`,
    );
    expect(within(list).queryByRole('link', { name: /^Tiger/ })).toBeNull();
  });

  it('shows an unread notification older than 200 others as new, marks it read and clears the badge', async () => {
    const pumpkin = notification({
      id: '00000000-0000-4000-8000-0000000000e1',
      kind: 'print_failed',
      printerName: 'Pumpkin',
      createdAt: '2026-10-19T08:00:00.000Z',
    });
    const busyDay = Array.from({ length: 250 }, (_, index) =>
      notification({
        id: idFor(1, index),
        printerName: 'Socks',
        createdAt: new Date(clock.now().getTime() - (index + 1) * 60_000).toISOString(),
        readAt: clock.now().toISOString(),
      }),
    );
    const fetch = serve([...busyDay, pumpkin]);
    renderNotifications(fetch);

    const fresh = await screen.findByRole('region', { name: 'New' });
    await waitFor(() => expect(fresh).toHaveTextContent('Pumpkin'));
    expect(fresh).toHaveTextContent('October 19, 08:00');
    await waitFor(() =>
      expect(readCalls(fetch).map((call) => call.body)).toEqual([{ ids: [pumpkin.id] }]),
    );
    await waitFor(() => expect(notificationLinks('Notifications')).toHaveLength(2));
    expect(notificationLinks(/unread/)).toEqual([]);
  });

  it('fetches every unread notification, beyond one page', async () => {
    const many = Array.from({ length: 520 }, (_, index) =>
      notification({
        id: idFor(2, index),
        printerName: 'Mittens',
        createdAt: new Date(clock.now().getTime() - (index + 1) * 1000).toISOString(),
      }),
    );
    const fetch = serve(many);
    renderNotifications(fetch);

    expect(await screen.findByText('520 new')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        readCalls(fetch)
          .flatMap((call) => (call.body as { ids: string[] }).ids)
          .sort(),
      ).toEqual(many.map((n) => n.id).sort()),
    );
  });

  it('deletes every notification after asking', async () => {
    const fetch = serve([oreo, tiger], {
      user: me({ permissions: ['notifications.manage', 'notifications.view', 'printers.view'] }),
    });
    renderNotifications(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Delete all' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete all notifications?' });
    expect(dialog).toHaveTextContent('This deletes every notification for everyone.');
    await user.click(within(dialog).getByRole('button', { name: 'Delete all' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: '/api/notifications',
        body: undefined,
      }),
    );
    expect(await screen.findByText('No notifications yet.')).toBeInTheDocument();
    expect(screen.queryByText(/new$/)).toBeNull();
  });

  it('offers no delete without notifications.manage', async () => {
    renderNotifications(serve([oreo]));
    await screen.findByRole('region', { name: 'New' });
    expect(screen.queryByRole('button', { name: 'Delete all' })).toBeNull();
  });

  it('names the farm, who and why for a clearing hold, and keeps each hold on its own line', async () => {
    const hold = (index: number, kind: string, by: string | null, endsAt: string | null) =>
      notification({
        id: idFor(7, index),
        kind,
        printerId: null,
        printerName: '',
        hold: { by, note: 'visitors on site', endsAt },
        createdAt: `2026-10-26T23:0${index}:00.000Z`,
      });
    renderNotifications(
      serve([
        hold(1, 'clearing_hold_set', 'whiskers', '2026-10-26T23:55:00.000Z'),
        hold(2, 'clearing_hold_changed', 'mittens', null),
        hold(3, 'clearing_hold_set', 'whiskers', null),
        hold(4, 'clearing_hold_ended', null, '2026-10-26T23:55:00.000Z'),
      ]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    await within(list).findByText(
      'Clearing on hold until 23:55, set by whiskers: visitors on site',
    );
    expect(within(list).getAllByText('Farm')).toHaveLength(4);
    expect(
      within(list).getByText(
        'Clearing hold changed by mittens: visitors on site, until someone ends it',
      ),
    ).toBeInTheDocument();
    expect(
      within(list).getByText('Clearing on hold, set by whiskers: visitors on site'),
    ).toBeVisible();
    expect(within(list).getByText('Clearing hold over at its end time')).toBeVisible();
  });

  it('names who set a print block and its note', async () => {
    const block = (index: number, kind: string, by: string | null) =>
      notification({
        id: idFor(8, index),
        kind,
        printerId: null,
        printerName: '',
        reason: 'cleaning day',
        hold: by === null ? null : { by, note: 'cleaning day', endsAt: null },
        createdAt: `2026-10-26T23:0${index}:00.000Z`,
      });
    renderNotifications(
      serve([
        block(1, 'print_block_set', 'whiskers'),
        block(2, 'print_block_changed', 'mittens'),
        block(3, 'print_block_lifted', 'whiskers'),
        block(4, 'print_block_set', null),
      ]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    await within(list).findByText('Print block set by whiskers: cleaning day');
    expect(within(list).getByText('Print block changed by mittens: cleaning day')).toBeVisible();
    expect(within(list).getByText('Print block lifted by whiskers: cleaning day')).toBeVisible();
    // A notification from before the server named the person still says the note.
    expect(within(list).getByText('Print block set: cleaning day')).toBeVisible();
  });

  it.each([
    [
      'en',
      'shadow',
      'tiger switched the scheduler to Shadow: the farm suggests plates and starts none.',
    ],
    [
      'en',
      'on',
      'tiger turned auto starts on: printers in auto take plates from their queues by themselves.',
    ],
    ['en', 'off', 'tiger turned auto starts off.'],
    [
      'uk',
      'shadow',
      'Планувальник перемкнуто в «Тіньовий» (tiger): ферма підказує плити, але сама не стартує.',
    ],
    ['uk', 'on', 'Автозапуск увімкнено (tiger): принтери в авто самі беруть плити зі своїх черг.'],
    ['uk', 'off', 'Автозапуск вимкнено (tiger).'],
  ] as const)(
    'says who switched the scheduler and to what, in %s (%s; scheduler switch spec 7.3)',
    async (language, mode, expected) => {
      activateLocale(language);
      renderNotifications(
        serve([
          notification({
            id: idFor(9, 1),
            kind: 'scheduler_mode_changed',
            printerId: null,
            printerName: '',
            reason: mode,
            hold: { by: 'tiger', note: '', endsAt: null },
          }),
        ]),
      );
      const list = await screen.findByRole('region', {
        name: language === 'en' ? 'Notification list' : 'Список сповіщень',
      });
      expect(await within(list).findByText(expected)).toBeVisible();
    },
  );

  it.each([
    ['en', 'In repair: clogged nozzle, cracked fan duct · Murka'],
    ['uk', 'На ремонті: забилось сопло, cracked fan duct · Murka'],
  ] as const)(
    'says why Whiskers is in repair and who sent it, in %s',
    async (language, expected) => {
      activateLocale(language);
      renderNotifications(
        serve([
          notification({
            id: idFor(9, 2),
            kind: 'sent_to_repair',
            printerName: 'Whiskers',
            reason: 'clogged_nozzle,other',
            detail: 'cracked fan duct',
            hold: { by: 'Murka', note: '', endsAt: null },
          }),
        ]),
      );
      const list = await screen.findByRole('region', {
        name: language === 'en' ? 'Notification list' : 'Список сповіщень',
      });
      expect(await within(list).findByText(expected)).toBeVisible();
    },
  );

  it.each([
    [
      '2026-10-27T00:40:00.000Z 2026-10-27T08:00:00.000Z',
      'Change the spool now. It runs out around 00:40, and the printer waits until 08:00.',
    ],
    [
      '2026-10-27T00:40:00.000Z',
      'Change the spool now. It runs out around 00:40, and the printer waits for a person.',
    ],
    [null, 'Change the spool now'],
  ])('tells of a spool to change now: %s', async (detail, expected) => {
    activateLocale('en');
    renderNotifications(
      serve([
        notification({
          id: idFor(9, 4),
          kind: 'spool_change_now',
          printerName: 'Luna',
          reason: null,
          detail,
        }),
      ]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    expect(await within(list).findByText(expected)).toBeVisible();
  });

  it.each([
    [
      'ai_key_expiring',
      '2027-03-21 colour_suggestions',
      'The key expires on Mar 21, 2027. Colour suggestions use it.',
    ],
    [
      'ai_key_expiring',
      '2027-03-21 farm_questions,docs_questions',
      'The key expires on Mar 21, 2027. Farm questions, Documentation questions use it.',
    ],
    ['ai_key_expiring', '2026-10-01', 'The key expired on Oct 1, 2026.'],
    [
      'ai_key_rejected',
      '2026-10-20 colour_suggestions',
      'The key does not work since Oct 20. Colour suggestions do not work.',
    ],
  ])('tells of an AI key: %s %s', async (kind, detail, expected) => {
    activateLocale('en');
    renderNotifications(
      serve([
        notification({
          id: idFor(9, 3),
          kind,
          printerId: null,
          printerName: 'Haiku cat',
          reason: 'c-haiku',
          detail,
        }),
      ]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    expect(await within(list).findByText(expected)).toBeVisible();
    expect(within(list).getByText('Haiku cat')).toBeVisible();
    expect(within(list).getByRole('link', { name: /Haiku cat/ })).toHaveAttribute(
      'href',
      '/settings?tab=external-services&section=ai',
    );
  });

  it.each([
    ['en', 'controlled', 0.67, 0.5, 'Bed deviation 0.67 mm, limit 0.5 (controlled measurement)'],
    ['en', 'quick', 1.2, 1, 'Bed deviation 1.20 mm, limit 1 (quick mesh)'],
    ['uk', 'controlled', 0.67, 0.5, 'Відхилення столу 0,67 мм, межа 0,5 (контрольне вимірювання)'],
    ['uk', 'quick', 1.2, 1, 'Відхилення столу 1,20 мм, межа 1 (швидка сітка)'],
  ] as const)(
    'gives the bed numbers of a warning in %s (%s)',
    async (language, kind, deviationMm, limitMm, expected) => {
      activateLocale(language);
      renderNotifications(
        serve(
          [
            notification({
              id: idFor(8, 1),
              kind: 'printer_warning',
              printerName: 'Mittens',
              reason: 'bed_out_of_level',
              bed: { kind, deviationMm, limitMm },
            }),
          ],
          { language },
        ),
      );
      expect(await screen.findByText(expected)).toBeVisible();
    },
  );

  it.each([
    [
      'en',
      'Wand handles x4.gcode waits to be linked to a plate: a new plate, sliced for Kitten Mini 0.6, sent through Cat Tower 0.4',
      'Wand handles x4: version 3 from OrcaSlicer, maps copied',
    ],
    [
      'uk',
      'Wand handles x4.gcode чекає на прив’язку до плити: нова плита, нарізано для Kitten Mini 0.6, надіслано через Cat Tower 0.4',
      'Wand handles x4: версія 3 з OrcaSlicer, зіставлення скопійовано',
    ],
  ] as const)(
    'says which file waits and which version a re-slice became, in %s',
    async (language, waiting, added) => {
      activateLocale(language);
      const upload = {
        uploadId: 'u1',
        fileName: 'Wand handles x4.gcode',
        plateId: null,
        plateName: null,
        versionNumber: null,
        slicer: 'OrcaSlicer',
        reasons: ['new_plate', 'profile_mismatch'],
        mismatch: { slicedFor: 'Kitten Mini 0.6', sentThrough: 'Cat Tower 0.4' },
        printRequested: false,
      };
      renderNotifications(
        serve(
          [
            notification({
              id: idFor(9, 1),
              kind: 'upload_waiting',
              printerId: null,
              printerName: '',
              upload,
            }),
            notification({
              id: idFor(9, 2),
              kind: 'plate_version_added',
              printerId: null,
              printerName: '',
              upload: {
                ...upload,
                uploadId: null,
                plateId: 'p1',
                plateName: 'Wand handles x4',
                versionNumber: 3,
                reasons: [],
                mismatch: null,
              },
            }),
          ],
          { language },
        ),
      );
      expect(await screen.findByText(waiting)).toBeVisible();
      expect(screen.getByText(added)).toBeVisible();
    },
  );

  it.each([
    ['en', 'Keychain cat.gcode waits to be printed once', 'Files'],
    ['uk', 'Keychain cat.gcode чекає на разовий друк', 'Файли'],
  ] as const)(
    'says which one-off file waits to be printed, in %s',
    async (language, line, subject) => {
      activateLocale(language);
      renderNotifications(
        serve(
          [
            notification({
              id: idFor(9, 3),
              kind: 'one_off_waiting',
              printerId: null,
              printerName: '',
              upload: {
                uploadId: 'u7',
                fileName: 'Keychain cat.gcode',
                plateId: null,
                plateName: null,
                versionNumber: null,
                slicer: 'OrcaSlicer',
                reasons: [],
                mismatch: null,
                printRequested: false,
              },
            }),
          ],
          { language },
        ),
      );
      expect(await screen.findByText(line)).toBeVisible();
      expect(screen.getByText(subject)).toBeVisible();
    },
  );

  it('leads from a one-off file that waits to its Print once on the plates page', async () => {
    renderNotifications(
      serve([
        notification({
          id: idFor(9, 4),
          kind: 'one_off_waiting',
          printerId: null,
          printerName: '',
          upload: {
            uploadId: 'u7',
            fileName: 'Keychain cat.gcode',
            plateId: null,
            plateName: null,
            versionNumber: null,
            slicer: 'OrcaSlicer',
            reasons: [],
            mismatch: null,
            printRequested: false,
          },
        }),
      ]),
    );
    const link = await screen.findByRole('link', { name: /Keychain cat\.gcode waits/ });
    expect(link).toHaveAttribute('href', '/plates?printOnce=u7');
  });

  it('names the day of a hold end that is not today', async () => {
    renderNotifications(
      serve([
        notification({
          id: idFor(8, 1),
          kind: 'clearing_hold_set',
          printerId: null,
          printerName: '',
          hold: { by: 'whiskers', note: 'open day', endsAt: '2026-10-28T09:00:00.000Z' },
          createdAt: '2026-10-26T23:01:00.000Z',
        }),
      ]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    expect(
      await within(list).findByText('Clearing on hold until Wed 09:00, set by whiskers: open day'),
    ).toBeVisible();
  });

  it('collapses repeats of the same kind for the same printer within a day', async () => {
    renderNotifications(serve([...mittensFailed, tiger]));

    const list = await screen.findByRole('region', { name: 'Notification list' });
    const row = await within(list).findByRole('link', { name: /^Mittens/ });
    expect(within(list).getAllByRole('link', { name: /^Mittens/ })).toHaveLength(1);
    expect(row).toHaveTextContent('Print failed');
    expect(row).toHaveTextContent('×3');
    expect(row).toHaveTextContent('23:30');
  });

  it('marks what it shows as read on opening and keeps it marked new for this visit', async () => {
    const fetch = serve([oreo, luna, ginger, tiger]);
    renderNotifications(fetch);

    await waitFor(() =>
      expect(readCalls(fetch)).toEqual([
        {
          method: 'POST',
          path: '/api/notifications/read',
          body: { ids: [oreo.id, luna.id, ginger.id] },
        },
      ]),
    );
    await waitFor(() => expect(notificationLinks('Notifications')).toHaveLength(2));
    const list = screen.getByRole('region', { name: 'Notification list' });
    expect(within(list).getByRole('link', { name: /^Oreo.*new/ })).toBeInTheDocument();
    expect(within(list).queryByText(/Tiger.*new/)).toBeNull();
    expect(screen.getByText('3 new')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mark/ })).toBeNull();
  });

  it('waits until the page is in view before it marks anything read', async () => {
    visibility = 'hidden';
    const fetch = serve([oreo, tiger]);
    renderNotifications(fetch);

    const list = await screen.findByRole('region', { name: 'Notification list' });
    await waitFor(() => expect(list).toHaveTextContent('Oreo'));
    expect(readCalls(fetch)).toEqual([]);

    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(readCalls(fetch)).toHaveLength(1));
  });

  it('says when it could not mark the notifications as read and tries again on request', async () => {
    const fetch = serve([oreo], { readStatus: 500 });
    renderNotifications(fetch);
    const user = userEvent.setup();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not mark the notifications as read.',
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(readCalls(fetch)).toHaveLength(2));
  });

  it('groups days and shows times in my time zone', async () => {
    // At 18:00 UTC today it was already 23:30 in Kolkata; there it is now 05:13 the next morning.
    const evening = { ...gingerRead, createdAt: '2026-10-26T18:00:00.000Z' };
    const read = { ...oreo, readAt: '2026-10-26T23:42:00.000Z' };
    renderNotifications(serve([read, evening], { timeZone: 'Asia/Kolkata' }));

    const list = await screen.findByRole('region', { name: 'Notification list' });
    await waitFor(() => expect(list).toHaveTextContent('23:30'));
    expect(list.textContent).toMatch(/^Today.*Oreo.*05:11.*Yesterday.*Ginger.*23:30$/);
  });

  it('groups by the day of my time zone, whatever zone the browser is in', async () => {
    // Now is 23:43 UTC on the 26th. The process, and so the browser, runs in Pacific/Kiritimati
    // (UTC+14), where both notifications fall on the 27th. The user's own zone is Etc/GMT-3, three
    // hours ahead of UTC (the sign is inverted): there it is 02:43 on the 27th, Ginger came at 23:30
    // the day before and Oreo at 00:30 today. The days must follow the user's zone.
    vi.stubEnv('TZ', 'Pacific/Kiritimati');
    try {
      const lateEvening = { ...gingerRead, createdAt: '2026-10-26T20:30:00.000Z' };
      const pastMidnight = {
        ...oreo,
        readAt: '2026-10-26T23:42:00.000Z',
        createdAt: '2026-10-26T21:30:00.000Z',
      };
      renderNotifications(serve([pastMidnight, lateEvening], { timeZone: 'Etc/GMT-3' }));

      const list = await screen.findByRole('region', { name: 'Notification list' });
      await waitFor(() => expect(list).toHaveTextContent('23:30'));
      expect(list.textContent).toMatch(/^Today.*Oreo.*00:30.*Yesterday.*Ginger.*23:30$/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    [1, '1 нове'],
    [3, '3 нові'],
    [5, '5 нових'],
  ])('counts %i new notifications with the Ukrainian plural', async (count, text) => {
    activateLocale('uk');
    const unread = [oreo, luna, ginger, ...mittensFailed].slice(0, count);
    renderNotifications(serve([...unread, tiger], { language: 'uk' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('says a printer was left on with no print', async () => {
    renderNotifications(
      serve([notification({ kind: 'printer_warning', printerName: 'Socks', reason: 'left_on' })]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    expect(await within(list).findByRole('link', { name: /^Socks/ })).toHaveTextContent(
      'No print, but a heater or the motors are on',
    );
  });

  it('says which printers a location lost and got back', async () => {
    const about = (id: number, kind: string) =>
      notification({
        id: idFor(5, 10 + id),
        kind,
        printerId: null,
        printerName: 'Cat room',
        reason: 'loc-1',
        detail: 'Tiger, Mittens',
        createdAt: `2026-10-26T23:3${id}:00.000Z`,
      });
    renderNotifications(serve([about(0, 'printers_unreachable'), about(1, 'printers_reachable')]));
    const list = await screen.findByRole('region', { name: 'Notification list' });
    expect(
      await within(list).findByText(
        'The server lost the link to every printer: Tiger, Mittens. Most likely the network or VPN, not the printers.',
      ),
    ).toBeInTheDocument();
    expect(
      within(list).getByText('The link to the printers is back: Tiger, Mittens'),
    ).toBeInTheDocument();
    expect(within(list).getAllByText('Cat room')).toHaveLength(2);
  });

  it('says why a print paused', async () => {
    const paused = (id: number, printerName: string, reason: string | null) =>
      notification({
        id: idFor(5, id),
        kind: 'print_paused',
        printerName,
        reason,
      });
    renderNotifications(
      serve([paused(0, 'Mittens', 'runout'), paused(1, 'Socks', 'jam'), paused(2, 'Oreo', null)]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    expect(await within(list).findByRole('link', { name: /^Mittens/ })).toHaveTextContent(
      'Print paused: out of filament',
    );
    expect(within(list).getByRole('link', { name: /^Socks/ })).toHaveTextContent(
      'Print paused: filament stuck',
    );
    const unknown = within(list).getByRole('link', { name: /^Oreo/ });
    expect(unknown).toHaveTextContent('Print paused');
    expect(unknown).not.toHaveTextContent('Print paused:');
  });

  it('says why “spool replaced” was not recorded', async () => {
    const refused = (id: number, printerName: string, reason: string) =>
      notification({ id: idFor(7, id), kind: 'spool_replaced_refused', printerName, reason });
    renderNotifications(
      serve([refused(0, 'Luna', 'no_unused_spool'), refused(1, 'Socks', 'cat_on_the_spool')]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    expect(await within(list).findByRole('link', { name: /^Luna/ })).toHaveTextContent(
      '“Spool replaced” was not recorded: Spoolman has no new spool of this filament',
    );
    // A reason from a newer server leaves the plain text.
    expect(within(list).getByRole('link', { name: /^Socks/ })).toHaveTextContent(
      /“Spool replaced” was not recorded(?!:)/,
    );
  });

  const repeat = (id: number, printerName: string, reason: string | null) =>
    notification({ id: idFor(6, id), kind: 'repeat_not_started', printerName, reason });

  it('says why a repeat did not start', async () => {
    renderNotifications(
      serve([
        repeat(0, 'Luna', 'needs_check,may_run_short'),
        repeat(1, 'Socks', 'cat_on_the_bed'),
        repeat(2, 'Oreo', null),
      ]),
    );
    const list = await screen.findByRole('region', { name: 'Notification list' });
    expect(await within(list).findByRole('link', { name: /^Luna/ })).toHaveTextContent(
      'A repeat did not start: the printer needs a check, the spool may run short',
    );
    // A reason from a newer server, and none at all, leave the plain text.
    for (const name of [/^Socks/, /^Oreo/]) {
      const plain = within(list).getByRole('link', { name });
      expect(plain).toHaveTextContent('A repeat did not start');
      expect(plain).not.toHaveTextContent('A repeat did not start:');
    }
  });

  it('says why a repeat did not start, in Ukrainian', async () => {
    activateLocale('uk');
    renderNotifications(
      serve([repeat(0, 'Luna', 'needs_check,may_run_short')], { language: 'uk' }),
    );
    expect(await screen.findByRole('link', { name: /^Luna/ })).toHaveTextContent(
      'Повтор друку не почався: принтеру потрібна перевірка, котушки може не вистачити',
    );
  });

  describe('closed notifications', () => {
    it('lists a closed one in the history, never as new, dimmed and with no new marker', async () => {
      const fetch = serve([oreo, whiskersCleared]);
      renderNotifications(fetch);

      const list = await screen.findByRole('region', { name: 'Notification list' });
      const fresh = await within(list).findByRole('region', { name: 'New' });
      expect(fresh).toHaveTextContent('Oreo');
      expect(fresh).not.toHaveTextContent('Whiskers');
      expect(await screen.findByText('1 new')).toBeInTheDocument();

      const earlier = within(list).getByRole('region', { name: 'Earlier' });
      const line = within(earlier).getByRole('link', { name: /^Whiskers/ });
      expect(line).toHaveTextContent('Print finished, clear the plate');
      expect(line).toHaveTextContent('Closed: plate cleared');
      expect(within(line).getByText('Whiskers')).toHaveClass('text-muted');
      expect(within(line).getByText('Closed: plate cleared')).toHaveClass('text-muted');
      expect(line).not.toHaveTextContent(/new/);
      expect(line.querySelector('.bg-brass-hi')).toBeNull();

      // The unread one is marked read; the closed one is not part of the unread business.
      await waitFor(() =>
        expect(readCalls(fetch).map((call) => call.body)).toEqual([{ ids: [oreo.id] }]),
      );
    });

    it('lists a closed one the server still calls unread under the history alone', async () => {
      renderNotifications(serve([whiskersCleared]));
      const list = await screen.findByRole('region', { name: 'Notification list' });
      expect(await within(list).findByText('Closed: plate cleared')).toBeInTheDocument();
      expect(within(list).queryByRole('region', { name: 'New' })).toBeNull();
      expect(screen.queryByText(/\d+ new/)).toBeNull();
    });

    it('moves a notification from new to the history when it closes during the visit', async () => {
      vi.stubGlobal('WebSocket', OpenSocket);
      const fetch = serve([oreo, luna]);
      renderNotifications(fetch);
      const fresh = await screen.findByRole('region', { name: 'New' });
      await waitFor(() => expect(fresh).toHaveTextContent('Oreo'));
      await waitFor(() => expect(readCalls(fetch)).toHaveLength(1));

      fetch.close(oreo.id, 'checked');
      act(() =>
        OpenSocket.current?.send({
          type: 'notification_closed',
          id: oreo.id,
          closedAt: clock.now().toISOString(),
          closedReason: 'checked',
        }),
      );

      const earlier = await screen.findByRole('region', { name: 'Earlier' });
      await within(earlier).findByText('Closed: checked');
      expect(screen.getByRole('region', { name: 'New' })).not.toHaveTextContent('Oreo');
      expect(await screen.findByText('1 new')).toBeInTheDocument();
    });

    it.each([
      ['en', 2],
      ['uk', 3],
    ] as const)('names every closing reason in %s', async (language, column) => {
      activateLocale(language);
      renderNotifications(serve([...closedForEveryReason(), oreo], { language }));
      const prefix = language === 'en' ? 'Closed' : 'Закрито';
      for (const row of CLOSED_REASONS) {
        expect(await screen.findByText(`${prefix}: ${row[column]}`)).toBeInTheDocument();
      }
    });

    it('says only "Closed" for a reason a newer server may send', async () => {
      renderNotifications(
        serve([
          oreo,
          {
            ...whiskersCleared,
            closedReason: 'tidied_up' as unknown as Notification['closedReason'],
          },
        ]),
      );
      const line = await screen.findByRole('link', { name: /^Whiskers/ });
      expect(within(line).getByText('Closed')).toBeInTheDocument();
    });

    it('keeps a closed and an open line of the same printer and kind apart', async () => {
      const open = notification({
        id: '00000000-0000-4000-8000-0000000000f2',
        printerId: WHISKERS,
        printerName: 'Whiskers',
        createdAt: '2026-10-26T23:25:00.000Z',
        readAt: '2026-10-26T23:26:00.000Z',
      });
      renderNotifications(serve([oreo, open, whiskersCleared]));
      const earlier = await screen.findByRole('region', { name: 'Earlier' });
      expect(within(earlier).getAllByRole('link', { name: /^Whiskers/ })).toHaveLength(2);
      expect(earlier).not.toHaveTextContent('×');
    });
  });
});
