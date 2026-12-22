import { describe, expect, it } from 'vitest';
import {
  type DispatcherMessageItem,
  DispatcherMessages,
  type DispatcherMessagesOptions,
  dispatcherMessageText,
} from './dispatcher-messages.ts';
import type { RecordedMessage } from './record.ts';

type Printer = DispatcherMessageItem['printers'][number];

const free = (name: string, reason: Printer['reason'] = null): Printer => ({
  id: name,
  name,
  state: 'free',
  reason,
});
const started = (name: string): Printer => ({ id: name, name, state: 'started', reason: null });

function item(overrides: Partial<DispatcherMessageItem> = {}): DispatcherMessageItem {
  return {
    channel: 'telegram',
    address: '501',
    language: 'en',
    timeZone: 'UTC',
    key: 'clear-1',
    location: { id: 'farm', name: 'Cat house' },
    severalLocations: false,
    clearedAt: '2026-11-25T20:00:00.000Z',
    clearedBy: ['bob'],
    schedulerOff: false,
    printers: [free('Mittens'), free('Socks'), free('Tiger')],
    done: false,
    ...overrides,
  };
}

describe('the text of a message about free printers (notifications design 8)', () => {
  it('names the free printers and who cleared them, with the reason of each', () => {
    const text = (language: 'en' | 'uk') =>
      dispatcherMessageText(
        item({
          language,
          printers: [
            free('Mittens', { kind: 'manual' }),
            started('Socks'),
            free('Tiger', {
              kind: 'nothing',
              why: 'colour',
              spool: { material: 'PLA', colour: 'white' },
            }),
            free('Luna', { kind: 'nothing', why: 'conditions', spool: null }),
            free('Twins', { kind: 'nothing', why: 'colour', spool: null, emptyTools: [0, 1] }),
          ],
        }),
      );
    expect(text('en')).toBe(
      'Free and waiting for a print: Mittens, Tiger, Luna, Twins. Cleared by bob at 20:00\n' +
        'Mittens: in Manual\n' +
        'Tiger: nothing in its queues takes its white PLA\n' +
        'Luna: nothing in its queues passes their conditions now\n' +
        'Twins: T0, T1 are empty\n' +
        'Started since: Socks',
    );
    expect(text('uk')).toBe(
      'Вільні й чекають на друк: Mittens, Tiger, Luna, Twins. Знято о 20:00 (bob)\n' +
        'Mittens: режим «Вручну»\n' +
        'Tiger: у його чергах немає нічого під PLA, white\n' +
        'Luna: жодна плита в його чергах зараз не проходить умов\n' +
        'Twins: T0, T1 порожні\n' +
        'Почали друк відтоді: Socks',
    );
  });

  it('says the scheduler is off, and a clear from the printer names nobody', () => {
    expect(dispatcherMessageText(item({ schedulerOff: true, clearedBy: [] }))).toBe(
      'Free and waiting for a print: Mittens, Socks, Tiger. Cleared at 20:00\n' +
        'Auto starts are off.',
    );
  });

  it('says so once every printer started, and once none waits any more', () => {
    const all = item({ done: true, printers: [started('Mittens'), started('Socks')] });
    expect(dispatcherMessageText(all)).toBe('All started: Mittens, Socks. Cleared by bob at 20:00');
    const gone = item({
      done: true,
      printers: [started('Mittens'), { id: 'Socks', name: 'Socks', state: 'other', reason: null }],
    });
    expect(dispatcherMessageText(gone)).toBe(
      'No printer waits any more: Mittens, Socks. Cleared by bob at 20:00\nStarted since: Mittens',
    );
    expect(dispatcherMessageText({ ...all, language: 'uk' })).toBe(
      'Усі почали друк: Mittens, Socks. Знято о 20:00 (bob)',
    );
  });
});

function setup(options: Partial<DispatcherMessagesOptions> = {}) {
  let feed: DispatcherMessageItem[] = [];
  let next = 100;
  const sent: Array<{ ref: number; text: string; ring: boolean }> = [];
  const edits: Array<{ ref: number; text: string }> = [];
  const messages = new DispatcherMessages({
    client: { GET: async () => ({ data: feed }) } as unknown as DispatcherMessagesOptions['client'],
    channel: 'telegram',
    send: async (_address, text, _rows, ring) => {
      next += 1;
      sent.push({ ref: next, text, ring });
      return next;
    },
    edit: async (_address, ref, text) => {
      edits.push({ ref, text });
    },
    ...options,
  });
  return {
    messages,
    sent,
    edits,
    poll: async (items: DispatcherMessageItem[]) => {
      feed = items;
      await messages.poll();
    },
  };
}

describe('DispatcherMessages', () => {
  it('sends one silent message per group once a printer is free, and edits it as printers start', async () => {
    const { sent, edits, poll } = setup();
    await poll([item({ printers: [{ ...free('Mittens'), state: 'pending' }] })]);
    expect(sent).toEqual([]);
    await poll([item()]);
    await poll([item()]);
    expect(sent).toEqual([
      {
        ref: 101,
        text: 'Free and waiting for a print: Mittens, Socks, Tiger. Cleared by bob at 20:00',
        ring: false,
      },
    ]);
    await poll([item({ printers: [free('Mittens'), started('Socks'), free('Tiger')] })]);
    expect(edits).toEqual([
      {
        ref: 101,
        text:
          'Free and waiting for a print: Mittens, Tiger. Cleared by bob at 20:00\n' +
          'Started since: Socks',
      },
    ]);
  });

  it('a group that is done is edited once and never sent again; a done group never told is left', async () => {
    const { sent, edits, poll } = setup();
    await poll([item()]);
    const done = item({
      done: true,
      printers: [started('Mittens'), started('Socks'), started('Tiger')],
    });
    await poll([done]);
    await poll([done]);
    await poll([item({ key: 'clear-2', done: true, printers: [started('Luna')] })]);
    expect(sent).toHaveLength(1);
    expect(edits.map((edit) => edit.text)).toEqual([
      'All started: Mittens, Socks, Tiger. Cleared by bob at 20:00',
    ]);
  });

  it('after a restart edits the message it sent before instead of sending again', async () => {
    const recorded = {
      id: 'm1',
      address: '501',
      ref: '77',
      shelf: 'dispatcher',
      state: null,
      locationId: 'farm',
      printerIds: ['Mittens', 'Socks', 'Tiger'],
      notificationIds: [],
      sentAt: '2026-11-25T20:05:00.000Z',
      removedAt: null,
    } as unknown as RecordedMessage;
    const { messages, sent, edits, poll } = setup({
      record: { editable: async () => [recorded], sent: () => {}, edited: () => {} } as never,
    });
    await messages.restore();
    await poll([item({ printers: [free('Mittens'), started('Socks'), free('Tiger')] })]);
    expect(sent).toEqual([]);
    expect(edits.map((edit) => edit.ref)).toEqual([77]);
  });

  it('after a restart gives the message back to the group it was sent for, not to an older one', async () => {
    // Mittens was cleared at 20:00 and started; cleared again at 20:30, and the message about it
    // went out at 20:35. The older group, now done, must leave that message alone.
    const recorded = {
      id: 'm2',
      address: '501',
      ref: '78',
      shelf: 'dispatcher',
      state: null,
      locationId: 'farm',
      printerIds: ['Mittens', 'Socks'],
      notificationIds: [],
      sentAt: '2026-11-25T20:35:00.000Z',
      removedAt: null,
    } as unknown as RecordedMessage;
    const { messages, sent, edits, poll } = setup({
      record: { editable: async () => [recorded], sent: () => {}, edited: () => {} } as never,
    });
    await messages.restore();
    await poll([
      item({ done: true, printers: [started('Mittens')] }),
      item({
        key: 'clear-2',
        clearedAt: '2026-11-25T20:30:00.000Z',
        printers: [free('Mittens'), free('Socks')],
      }),
    ]);
    expect(sent).toEqual([]);
    expect(edits).toEqual([
      { ref: 78, text: 'Free and waiting for a print: Mittens, Socks. Cleared by bob at 20:30' },
    ]);
  });

  it('after a restart leaves the notifications that share the dispatcher shelf alone', async () => {
    // "Mittens went offline" went to the dispatcher at 20:10, about the same printer and after the
    // clear: it is the notifier's message, not one about free printers.
    const notice = {
      id: 'm3',
      address: '501',
      ref: '79',
      shelf: 'dispatcher',
      state: null,
      locationId: 'farm',
      printerIds: ['Mittens'],
      notificationIds: ['offline-1'],
      sentAt: '2026-11-25T20:10:00.000Z',
      removedAt: null,
    } as unknown as RecordedMessage;
    const { messages, sent, edits, poll } = setup({
      record: { editable: async () => [notice], sent: () => {}, edited: () => {} } as never,
    });
    await messages.restore();
    await poll([item({ done: true, printers: [started('Mittens')] })]);
    await poll([item({ key: 'clear-2', clearedAt: '2026-11-25T20:05:00.000Z' })]);
    expect(edits).toEqual([]);
    expect(sent.map((message) => message.ref)).toEqual([101]);
  });

  it('after a restart a group that is done takes one message back, not another one each poll', async () => {
    const kept = (id: string, ref: string, sentAt: string) =>
      ({
        id,
        address: '501',
        ref,
        shelf: 'dispatcher',
        state: null,
        locationId: 'farm',
        printerIds: ['Mittens', 'Socks', 'Tiger'],
        notificationIds: [],
        sentAt,
        removedAt: null,
      }) as unknown as RecordedMessage;
    const { messages, edits, poll } = setup({
      record: {
        editable: async () => [
          kept('m4', '80', '2026-11-25T20:05:00.000Z'),
          kept('m5', '81', '2026-11-25T20:06:00.000Z'),
        ],
        sent: () => {},
        edited: () => {},
      } as never,
    });
    await messages.restore();
    const done = item({
      done: true,
      printers: [started('Mittens'), started('Socks'), started('Tiger')],
    });
    await poll([done]);
    await poll([done]);
    await poll([done]);
    expect(edits.map((edit) => edit.ref)).toEqual([80]);
  });
});
