import { describe, expect, it } from 'vitest';
import type { ButtonRow } from './controls.ts';
import { Apologies } from './farewells.ts';
import type { ChannelLink, LinkCache } from './links.ts';
import type { ChannelRecord } from './record.ts';
import {
  VISIT_DATA,
  type VisitMessageItem,
  VisitMessages,
  type VisitMessagesOptions,
  visitAnswerOf,
  visitButtonData,
  visitMessageText,
} from './visit-messages.ts';

const LOCATION = '0b7c4a3e-1f2d-4c5b-9a8e-7d6c5b4a3f21';

function item(overrides: Partial<VisitMessageItem> = {}): VisitMessageItem {
  return {
    channel: 'telegram',
    address: '4001',
    chatKind: 'private',
    language: 'en',
    timeZone: 'UTC',
    location: { id: LOCATION, name: 'Farm' },
    severalLocations: false,
    callId: 'call-1',
    state: 'time_to_go',
    at: null,
    ring: true,
    alreadyRang: false,
    noNeedToGo: false,
    you: false,
    printers: ['Mittens', 'Socks', 'Tiger'].map((name) => ({
      id: name,
      name,
      action: 'clear' as const,
      runId: null,
      nozzleC: null,
    })),
    next: null,
    onMyWay: null,
    buttons: ['going', 'decline'],
    take: [],
    repeatObstacles: [],
    about: false,
    runouts: [],
    runoutAdvice: [],
    doneAt: null,
    greeting: null,
    cleared: 0,
    spoolsReplaced: 0,
    checked: 0,
    resumed: 0,
    ...overrides,
  };
}

function link(overrides: Partial<ChannelLink> = {}): ChannelLink {
  return {
    address: '4001',
    userId: 'u-ann',
    username: 'ann',
    permissions: ['printers.operate', 'printers.view', 'notifications.view', 'prints.start'],
    locale: null,
    chatKind: 'private',
    notify: true,
    actor: '4001',
    title: null,
    settings: null,
    language: 'en',
    timeZone: 'UTC',
    groupS: 30,
    closedMessages: 'leave',
    ...overrides,
  } as ChannelLink;
}

interface Sent {
  ref: number;
  text: string;
  rows: ButtonRow[];
  ring: boolean;
}

/** A chat's outbox and a feed the test sets before each poll. */
function setup(options: Partial<VisitMessagesOptions> = {}, chat: ChannelLink = link()) {
  let feed: VisitMessageItem[] = [];
  let next = 100;
  const sent: Sent[] = [];
  const edits: Array<{ ref: number; text: string; rows: ButtonRow[] }> = [];
  const removed: number[] = [];
  const messages = new VisitMessages({
    client: { GET: async () => ({ data: feed }) } as unknown as VisitMessagesOptions['client'],
    channel: 'telegram',
    links: { get: async () => chat } as unknown as LinkCache,
    send: async (_address, text, rows, ring) => {
      next += 1;
      sent.push({ ref: next, text, rows, ring });
      return next;
    },
    edit: async (_address, ref, text, rows) => {
      edits.push({ ref, text, rows });
    },
    remove: async (_address, ref) => {
      removed.push(ref);
    },
    ...options,
  });
  return {
    messages,
    sent,
    edits,
    removed,
    poll: async (items: VisitMessageItem[]) => {
      feed = items;
      await messages.poll();
    },
    feedTo: (items: VisitMessageItem[]) => {
      feed = items;
    },
  };
}

const planned = item({
  callId: null,
  state: 'planned',
  at: '2026-11-17T10:50:00.000Z',
  ring: false,
  buttons: [],
  printers: [
    ...item().printers,
    { id: 'Luna', name: 'Luna', action: 'clear', runId: null, nozzleC: null },
  ],
});
const labels = (rows: ButtonRow[]) => rows.map((row) => row.map((button) => button.text));

describe('VisitMessages (notifications design 5.1)', () => {
  it('the planned message reads Visit at 10:50 and goes out without a sound', async () => {
    const { sent, poll } = setup();
    await poll([planned]);
    expect(sent).toEqual([
      {
        ref: 101,
        text: 'Visit at 10:50: Mittens, Socks, Tiger, Luna (4 printers)',
        rows: [],
        ring: false,
      },
    ]);
  });

  it('time to go removes the planned message and rings once', async () => {
    const { sent, removed, poll } = setup();
    await poll([planned]);
    await poll([item()]);
    await poll([item()]);
    expect(removed).toEqual([101]);
    expect(sent.slice(1)).toEqual([
      {
        ref: 102,
        text: 'Time to go: Mittens, Socks, Tiger (3 printers)',
        rows: [
          [{ text: 'I’m going', data: `pb:v:g:${LOCATION}` }],
          [{ text: 'Not going', data: `pb:v:d:${LOCATION}` }],
        ],
        ring: true,
      },
    ]);
  });

  it('a chat not called yet sees the call by an edit, without a sound', async () => {
    const { sent, edits, poll } = setup();
    await poll([planned]);
    await poll([item({ ring: false })]);
    expect(sent).toHaveLength(1);
    expect(edits.map((edit) => edit.text)).toEqual([
      'Time to go: Mittens, Socks, Tiger (3 printers)',
    ]);
  });

  it('a printer ready after the call joins the message by an edit', async () => {
    const { sent, edits, poll } = setup();
    await poll([item()]);
    await poll([item({ printers: planned.printers })]);
    expect(sent).toHaveLength(1);
    expect(edits[0]?.text).toBe('Time to go: Mittens, Socks, Tiger, Luna (4 printers)');
  });

  it('I’m going turns it into You are on the way with clearing buttons and Not going', async () => {
    const { edits, poll } = setup();
    await poll([item()]);
    await poll([
      item({
        state: 'on_the_way',
        ring: false,
        you: true,
        buttons: ['clear', 'not_going'],
        printers: [
          { id: 'Mittens', name: 'Mittens', action: 'clear', runId: 'run-m', nozzleC: null },
        ],
      }),
    ]);
    expect(edits[0]?.text).toBe('You are on the way: Mittens');
    expect(labels(edits[0]?.rows ?? [])).toEqual([
      ['Mittens: Cleared', 'Mittens: Cleared, repeat', 'Mittens: Rejects…'],
      ['Not going'],
    ]);
  });

  it('leaves out Cleared, repeat for a printer whose next plate the farm starts itself', async () => {
    const { edits, poll } = setup({ farmStartsNext: async () => new Set(['Mittens']) });
    await poll([item()]);
    await poll([
      item({
        state: 'on_the_way',
        ring: false,
        you: true,
        buttons: ['clear', 'not_going'],
        printers: [
          { id: 'Mittens', name: 'Mittens', action: 'clear', runId: 'run-m', nozzleC: null },
          { id: 'Socks', name: 'Socks', action: 'clear', runId: 'run-s', nozzleC: null },
        ],
      }),
    ]);
    expect(labels(edits[0]?.rows ?? [])).toEqual([
      ['Mittens: Cleared', 'Mittens: Rejects…'],
      ['Socks: Cleared', 'Socks: Cleared, repeat', 'Socks: Rejects…'],
      ['Not going'],
    ]);
  });

  it('Ann is on the way (since 10:41) in Bob’s chat, and Bob, who was called, hears it once', async () => {
    const { sent, edits, poll } = setup();
    await poll([item()]);
    const onTheWay = item({
      state: 'on_the_way',
      ring: false,
      noNeedToGo: true,
      buttons: [],
      onMyWay: {
        locationId: LOCATION,
        userId: 'u-ann',
        username: 'ann',
        since: '2026-11-17T10:41:00.000Z',
        until: '2026-11-17T11:11:00.000Z',
        setBy: null,
        kind: 'going',
        callAt: null,
      },
    });
    await poll([onTheWay]);
    await poll([onTheWay]);
    expect(sent.slice(1)).toEqual([
      { ref: 102, text: 'ann is on the way (since 10:41), no need to go.', rows: [], ring: true },
    ]);
    expect(edits.map((edit) => edit.text)).toEqual([
      'ann is on the way (since 10:41): Mittens, Socks, Tiger',
    ]);
  });

  it('the next visit line and the postpone button when Luna is near', async () => {
    const { sent, poll } = setup();
    await poll([
      item({
        buttons: ['going', 'postpone', 'decline'],
        next: { at: '2026-11-17T10:50:00.000Z', printers: [{ id: 'Luna', name: 'Luna' }] },
      }),
    ]);
    expect(sent[0]?.text).toBe(
      'Time to go: Mittens, Socks, Tiger (3 printers)\nNext visit at 10:50: Luna',
    );
    expect(labels(sent[0]?.rows ?? [])).toEqual([
      ['I’m going', 'I’ll go on the next one'],
      ['Not going'],
    ]);
  });

  it('the postponed message reads You go at 10:50 with Going now', async () => {
    const { edits, poll } = setup();
    await poll([item()]);
    await poll([
      item({
        state: 'postponed',
        ring: false,
        you: true,
        at: '2026-11-17T10:50:00.000Z',
        buttons: ['going_now'],
      }),
    ]);
    expect(edits[0]?.text).toBe('You go at 10:50: Mittens, Socks, Tiger');
    expect(labels(edits[0]?.rows ?? [])).toEqual([['Going now']]);
  });

  it('Visit done at 11:06: 3 printers cleared', async () => {
    const { edits, poll } = setup();
    await poll([item()]);
    await poll([
      item({
        state: 'done',
        ring: false,
        buttons: [],
        doneAt: '2026-11-17T11:06:00.000Z',
        cleared: 3,
      }),
    ]);
    expect(edits).toEqual([
      { ref: 101, text: 'Visit done at 11:06: 3 printers cleared', rows: [] },
    ]);
  });

  it('a visit done is corrected when a spool replacement is recorded late', async () => {
    const { sent, edits, poll } = setup();
    const done = (counts: Partial<VisitMessageItem>) =>
      item({
        state: 'done',
        ring: false,
        buttons: [],
        doneAt: '2026-11-17T11:06:00.000Z',
        ...counts,
      });
    await poll([item()]);
    await poll([done({ spoolsReplaced: 2, resumed: 1 })]);
    await poll([done({ spoolsReplaced: 3 }), planned]);
    await poll([done({ spoolsReplaced: 3 }), planned]);
    expect(edits.map(({ ref, text }) => ({ ref, text }))).toEqual([
      { ref: 101, text: 'Visit done at 11:06: 2 spools replaced, 1 print resumed' },
      { ref: 101, text: 'Visit done at 11:06: 3 spools replaced' },
    ]);
    // The next visit has a message of its own meanwhile.
    expect(sent.map(({ ref }) => ref)).toEqual([101, 102]);
  });

  it('a call the chat already rang about comes without a sound, and once', async () => {
    const { sent, removed, poll } = setup();
    await poll([item({ alreadyRang: true })]);
    await poll([item({ alreadyRang: true })]);
    expect(sent).toMatchObject([{ ring: false }]);
    expect(sent[0]?.text).toContain('Time to go');
    expect(removed).toEqual([]);
  });

  it('a chat that cannot be sent to silently still gets the call it already rang about', async () => {
    const { sent, poll } = setup({ sendsSilently: () => false });
    await poll([item({ alreadyRang: true })]);
    expect(sent).toMatchObject([{ ring: true }]);
  });

  it('a visit that only changed a spool says so and claims no clear, in both languages', () => {
    const done = (language: 'en' | 'uk', counts: Partial<VisitMessageItem>) =>
      visitMessageText(
        item({
          language,
          state: 'done',
          doneAt: '2026-11-17T14:33:00.000Z',
          printers: [
            { id: 'Tiger', name: 'Tiger', action: 'spool_change', runId: null, nozzleC: null },
          ],
          ...counts,
        }),
      );
    expect(done('en', { spoolsReplaced: 1 })).toBe('Visit done at 14:33: 1 spool replaced');
    expect(done('uk', { spoolsReplaced: 1 })).toBe('Обхід завершено о 14:33: замінено 1 котушку');
    // Nobody pressed "Spool replaced": the print simply went on.
    expect(done('en', { resumed: 1 })).toBe('Visit done at 14:33: 1 print resumed');
    expect(done('uk', { resumed: 1 })).toBe('Обхід завершено о 14:33: продовжено 1 друк');
    expect(done('en', {})).toBe('Visit done at 14:33');
    expect(done('uk', {})).toBe('Обхід завершено о 14:33');
  });

  it('names each kind of thing a visit did, with its count', () => {
    const counts = { cleared: 2, spoolsReplaced: 2, checked: 1, resumed: 5 };
    const done = (language: 'en' | 'uk') =>
      visitMessageText(
        item({ language, state: 'done', doneAt: '2026-11-17T14:33:00.000Z', ...counts }),
      );
    expect(done('en')).toBe(
      'Visit done at 14:33: 2 printers cleared, 2 spools replaced, 1 printer checked, 5 prints resumed',
    );
    expect(done('uk')).toBe(
      'Обхід завершено о 14:33: знято 2 принтери, замінено 2 котушки, перевірено 1 принтер, продовжено 5 друків',
    );
  });

  describe('spools that will likely run out (spool runout warning design)', () => {
    const at = (time: string) => `2026-11-17T${time}:00.000Z`;
    const of = (name: string) => ({ id: name, name });
    const changes = ['Mittens', 'Socks'].map((name) => ({
      ...of(name),
      action: 'spool_change' as const,
      runId: null,
      nozzleC: null,
    }));
    const take = [{ filament: 'Whisker Works PLA Matte Black', spools: 2 }];

    it('are a visit of their own, around their time', () => {
      const visit = { ...planned, at: at('08:55'), about: true, printers: changes, take };
      expect(visitMessageText(visit)).toBe(
        [
          'Visit around 08:55: Mittens, Socks (2 printers)',
          'Change the spool: Mittens, Socks',
          'Take: Whisker Works PLA Matte Black, 2 spools',
        ].join('\n'),
      );
      expect(visitMessageText({ ...visit, language: 'uk' })).toBe(
        [
          'Обхід близько 08:55: Mittens, Socks (2 принтери)',
          'Замініть котушку: Mittens, Socks',
          'Взяти: Whisker Works PLA Matte Black, котушок: 2',
        ].join('\n'),
      );
    });

    it('or lines beside the visit to the plates', () => {
      const visit = {
        ...planned,
        at: at('10:19'),
        printers: item().printers,
        take,
        runouts: [
          { printer: of('Luna'), at: null },
          { printer: of('Mittens'), at: at('08:55') },
          { printer: of('Socks'), at: at('09:00') },
        ],
      };
      expect(visitMessageText(visit)).toBe(
        [
          'Visit at 10:19: Mittens, Socks, Tiger (3 printers)',
          'Luna: the spool runs out any moment',
          'The spool runs out before that: Mittens around 08:55, Socks around 09:00',
          'Take: Whisker Works PLA Matte Black, 2 spools',
        ].join('\n'),
      );
      expect(
        visitMessageText({ ...visit, language: 'uk' })
          .split('\n')
          .slice(1, 3),
      ).toEqual([
        'Luna: котушка закінчиться будь-якої миті',
        'Котушка закінчиться раніше: Mittens близько 08:55, Socks близько 09:00',
      ]);
    });

    it('and the whole message when no visit is planned', () => {
      const alone = {
        ...planned,
        at: null,
        printers: [],
        runouts: [{ printer: of('Luna'), at: null }],
        severalLocations: true,
      };
      expect(visitMessageText(alone)).toBe('Farm. Luna: the spool runs out any moment');
      const greeting = { head: 'morning' as const, whileNobody: [], nothingHappened: false };
      expect(visitMessageText({ ...alone, greeting })).toBe(
        'Farm. Good morning.\nLuna: the spool runs out any moment',
      );
    });
  });

  it('names what to change and what to bring', async () => {
    expect(
      visitMessageText(
        item({
          printers: [
            { id: 'Mittens', name: 'Mittens', action: 'clear', runId: null, nozzleC: null },
            { id: 'Tiger', name: 'Tiger', action: 'spool_change', runId: null, nozzleC: null },
          ],
          take: [{ filament: 'PLA black', spools: 1 }],
        }),
      ),
    ).toBe(
      'Time to go: Mittens, Tiger (2 printers)\nChange the spool: Tiger\nTake: PLA black, 1 spool',
    );
  });

  it('says where Cleared, repeat will not work and what to do about a spool that may run short', () => {
    const repeat = (language: 'en' | 'uk') =>
      visitMessageText(
        item({
          language,
          printers: ['Mittens', 'Socks', 'Tiger', 'Luna'].map((name) => ({
            id: name,
            name,
            action: 'clear' as const,
            runId: null,
            nozzleC: null,
          })),
          repeatObstacles: [
            { printer: { id: 'Tiger', name: 'Tiger' }, reasons: ['spool_unknown'] },
            {
              printer: { id: 'Twins', name: 'Twins' },
              reasons: ['not_on_list', 'spool_unknown', 'no_version'],
              tools: [
                { tool: 0, reasons: ['not_on_list'] },
                { tool: 1, reasons: ['spool_unknown'] },
              ],
            },
            {
              printer: { id: 'Socks', name: 'Socks' },
              reasons: ['colour_refused', 'no_version'],
            },
          ],
          runoutAdvice: [
            {
              printer: { id: 'Luna', name: 'Luna' },
              advice: 'change_now',
              from: '2026-11-17T20:50:00.000Z',
              to: '2026-11-17T21:20:00.000Z',
              waitsUntil: '2026-11-18T08:00:00.000Z',
            },
            {
              printer: { id: 'Mittens', name: 'Mittens' },
              advice: 'leave_it',
              from: '2026-11-17T15:10:00.000Z',
              to: '2026-11-17T15:40:00.000Z',
              waitsUntil: '2026-11-17T15:45:00.000Z',
            },
          ],
          take: [{ filament: 'PLA black', spools: 2 }],
        }),
      );
    expect(repeat('en')).toBe(
      'Time to go: Mittens, Socks, Tiger, Luna (4 printers)\n' +
        '“Cleared, repeat” will not work: Tiger (no spool known), Twins (no plate version, T0: the plate’s profile is not on its list, T1: no spool known), Socks (the order refuses the colour, no plate version)\n' +
        'Luna: change the spool before the repeat, or it stops at 20:50 and waits until 08:00\n' +
        'Mittens: the repeat uses the spool up; it runs out between 15:10 and 15:40\n' +
        'Take: PLA black, 2 spools',
    );
    expect(repeat('uk')).toBe(
      'Пора йти: Mittens, Socks, Tiger, Luna (4 принтери)\n' +
        '«Знято, повторити» не спрацює: Tiger (котушка невідома), Twins (немає версії плити, T0: профілю плити немає в його списку, T1: котушка невідома), Socks (замовлення не бере цей колір, немає версії плити)\n' +
        'Luna: замініть котушку перед повтором, інакше друк зупиниться о 20:50 і чекатиме до 08:00\n' +
        'Mittens: повтор використає котушку до кінця; вона закінчиться між 15:10 і 15:40\n' +
        'Взяти: PLA black, котушок: 2',
    );
  });

  it('says a spool that runs out with no visit to change it waits for a person', () => {
    const text = visitMessageText(
      item({
        runoutAdvice: [
          {
            printer: { id: 'Luna', name: 'Luna' },
            advice: 'change_now',
            from: '2026-11-17T20:50:00.000Z',
            to: '2026-11-17T21:20:00.000Z',
            waitsUntil: null,
          },
        ],
      }),
    );
    expect(text).toContain(
      'Luna: change the spool before the repeat, or it stops at 20:50 and waits for a person',
    );
  });

  it('says beside a printer which nozzle the farm heats, and nothing for one it does not', () => {
    const heated = (language: 'en' | 'uk') =>
      visitMessageText(
        item({
          language,
          state: 'on_the_way',
          you: true,
          printers: [
            { id: 'Tiger', name: 'Tiger', action: 'spool_change', runId: null, nozzleC: 220 },
            { id: 'Luna', name: 'Luna', action: 'spool_change', runId: null, nozzleC: null },
            { id: 'Socks', name: 'Socks', action: 'look', runId: null, nozzleC: 235 },
          ],
        }),
      );
    expect(heated('en')).toBe(
      'You are on the way: Tiger, Luna, Socks\n' +
        'Change the spool: Tiger (nozzle heating to 220 °C), Luna\n' +
        'Look at: Socks (nozzle heating to 235 °C)',
    );
    expect(heated('uk')).toContain(
      'Замініть котушку: Tiger (сопло гріється до 220 °C), Luna\n' +
        'Погляньте на: Socks (сопло гріється до 235 °C)',
    );
  });

  it('writes Ukrainian', () => {
    expect(visitMessageText(item({ language: 'uk' }))).toBe(
      'Пора йти: Mittens, Socks, Tiger (3 принтери)',
    );
  });

  it('a new call replaces the message of the one before', async () => {
    const { sent, removed, poll } = setup();
    await poll([item()]);
    await poll([item({ callId: 'call-2' })]);
    expect(removed).toEqual([101]);
    expect(sent.map((message) => message.ref)).toEqual([101, 102]);
  });

  it('a message that cannot be edited is sent again without a sound', async () => {
    const gone = new Error('message to edit not found');
    const { sent, poll } = setup({
      edit: async () => {
        throw gone;
      },
      cannotEdit: (error) => error === gone,
    });
    await poll([item()]);
    await poll([item({ printers: planned.printers })]);
    expect(sent.map((message) => message.ring)).toEqual([true, false]);
  });

  it('a chat that cannot be sent to silently gets no planned message', async () => {
    const { sent, poll } = setup({ sendsSilently: () => false });
    await poll([planned]);
    expect(sent).toEqual([]);
    await poll([item()]);
    expect(sent.map((message) => message.ring)).toEqual([true]);
  });

  it('a restart edits the message sent before it', async () => {
    const record = {
      editable: async () => [
        {
          id: 'm1',
          address: '4001',
          chatKind: 'private',
          userId: 'u-ann',
          shelf: 'visit',
          state: 'time_to_go',
          locationId: LOCATION,
          printerIds: ['Mittens'],
          notificationIds: [],
          rang: true,
          ref: '77',
          sentAt: '2026-11-17T10:40:00.000Z',
          editedAt: null,
          removedAt: null,
        },
      ],
      sent: () => {},
      edited: () => {},
      removed: () => {},
    } as unknown as ChannelRecord;
    const { sent, edits, messages, feedTo } = setup({ record });
    feedTo([item()]);
    await messages.start();
    await messages.stop();
    expect(sent).toEqual([]);
    expect(edits[0]?.ref).toBe(77);
  });

  it('a chat the channel shows visits to in its own way gets nothing', async () => {
    const { sent, poll } = setup({ skips: () => true });
    await poll([item()]);
    expect(sent).toEqual([]);
  });

  it('greets with the call and what happened while nobody was here', () => {
    const text = visitMessageText(
      item({
        printers: [item().printers[0] as VisitMessageItem['printers'][number]],
        greeting: {
          head: 'morning',
          nothingHappened: false,
          whileNobody: [
            {
              kind: 'print_failed',
              reason: null,
              detail: 'Lost communication with MCU',
              printers: ['Whiskers', 'Smokey'],
              at: '2026-11-17T05:50:00.000Z',
            },
          ],
        },
      }),
    );
    expect(text).toBe(
      [
        'Good morning. Time to go: Mittens (1 printer)',
        'While nobody was here:',
        '05:50 Whiskers, Smokey: print failed, Klipper stopped: Lost communication with MCU',
      ].join('\n'),
    );
  });

  it('greets without a call: nothing happened, and the next visit', () => {
    const quiet = { head: 'evening' as const, whileNobody: [], nothingHappened: true };
    expect(visitMessageText({ ...planned, greeting: quiet })).toBe(
      [
        'Good evening. Nothing happened while nobody was here.',
        'Visit at 10:50: Mittens, Socks, Tiger, Luna (4 printers)',
      ].join('\n'),
    );
    expect(visitMessageText({ ...planned, at: null, printers: [], greeting: quiet })).toBe(
      'Good evening. Nothing happened while nobody was here.',
    );
    const afternoon = { head: 'afternoon' as const, whileNobody: [], nothingHappened: false };
    expect(visitMessageText({ ...planned, at: null, printers: [], greeting: afternoon })).toBe(
      'Good afternoon.',
    );
  });

  it('greets in Ukrainian', () => {
    const quiet = { head: 'morning' as const, whileNobody: [], nothingHappened: true };
    expect(visitMessageText({ ...planned, language: 'uk', greeting: quiet })).toBe(
      [
        'Доброго ранку. Поки нікого не було, нічого не сталося.',
        'Обхід о 10:50: Mittens, Socks, Tiger, Luna (4 принтери)',
      ].join('\n'),
    );
  });

  it('a greeting is a new message, never an edit of one sent before the shift', async () => {
    // Friday's call is still open on Monday morning when Ann's shift begins.
    const { sent, edits, removed, poll } = setup();
    await poll([item()]);
    const morning = { head: 'morning' as const, whileNobody: [], nothingHappened: false };
    await poll([item({ ring: false, greeting: morning })]);
    expect(removed).toEqual([101]);
    expect(sent.map((message) => [message.ref, message.text.split('\n')[0]])).toEqual([
      [101, 'Time to go: Mittens, Socks, Tiger (3 printers)'],
      [102, 'Good morning. Time to go: Mittens, Socks, Tiger (3 printers)'],
    ]);
    // The greeting stays on its message, edited as the visit changes.
    await poll([item({ ring: false, greeting: morning, buttons: ['going'] })]);
    await poll([item({ ring: false, buttons: ['going'] })]);
    await poll([item({ ring: false, greeting: morning, buttons: ['going'] })]);
    expect(sent).toHaveLength(2);
    expect(edits.map((edit) => edit.ref)).toEqual([102, 102, 102]);
  });

  it('a message restored after a restart keeps its place when it greets', async () => {
    const record = {
      editable: async () => [
        {
          id: 'm1',
          address: '4001',
          chatKind: 'private',
          userId: 'u-ann',
          shelf: 'visit',
          state: 'planned',
          locationId: LOCATION,
          printerIds: [],
          notificationIds: [],
          rang: false,
          ref: '77',
          sentAt: '2026-11-17T08:00:00.000Z',
          editedAt: null,
          removedAt: null,
        },
      ],
      sent: () => {},
      edited: () => {},
      removed: () => {},
    } as unknown as ChannelRecord;
    const { sent, edits, messages, feedTo } = setup({ record });
    const morning = { head: 'morning' as const, whileNobody: [], nothingHappened: true };
    feedTo([{ ...planned, greeting: morning }]);
    await messages.start();
    await messages.stop();
    expect(sent).toEqual([]);
    expect(edits[0]?.ref).toBe(77);
  });

  it('records the “no need to go” notice apart from the visit message', async () => {
    const recorded: Array<{ shelf: string; state: string | null | undefined }> = [];
    const record = {
      editable: async () => [],
      sent: (_address: string, _ref: number, about: { shelf: string; state?: string | null }) =>
        recorded.push({ shelf: about.shelf, state: about.state }),
      edited: () => {},
      removed: () => {},
    } as unknown as ChannelRecord;
    const { poll } = setup({ record });
    await poll([item()]);
    await poll([item({ state: 'on_the_way', ring: false, noNeedToGo: true, buttons: [] })]);
    expect(recorded).toEqual([
      { shelf: 'visit', state: 'time_to_go' },
      { shelf: 'now', state: undefined },
    ]);
  });

  it('a chat that cannot be sent to silently still gets its greeting', async () => {
    const { sent, poll } = setup({ sendsSilently: () => false });
    await poll([
      { ...planned, greeting: { head: 'morning', whileNobody: [], nothingHappened: true } },
    ]);
    expect(sent.map((message) => message.ring)).toEqual([false]);
  });

  it('the first call after a farewell says sorry and keeps it; the next call does not', async () => {
    const apologies = new Apologies({ now: () => new Date('2026-11-17T20:40:00.000Z') });
    apologies.owe('4001', new Date('2026-11-17T22:20:00.000Z'));
    const { sent, edits, poll } = setup({ apologies });
    await poll([item()]);
    const sorry = 'Sorry, something came up after all. Have a look if you still can.';
    expect(sent[0]?.text.split('\n')[0]).toBe(sorry);
    await poll([item({ printers: item().printers.slice(0, 2) })]);
    expect(edits[0]?.text.split('\n')[0]).toBe(sorry);
    await poll([item({ callId: 'call-2' })]);
    expect(sent.at(-1)?.text.split('\n')[0]).toBe('Time to go: Mittens, Socks, Tiger (3 printers)');
  });

  it('answers carry their location within 64 bytes', () => {
    const data = visitButtonData('postpone', LOCATION);
    expect(data.length).toBeLessThanOrEqual(64);
    const match = VISIT_DATA.exec(data);
    expect(match?.[2]).toBe(LOCATION);
    expect(visitAnswerOf(match?.[1] ?? '')).toBe('postpone');
  });
});
