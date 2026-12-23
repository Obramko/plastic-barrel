import { FakeClock } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import type { ChannelLink } from './links.ts';
import type { RecordedMessage } from './record.ts';
import { Sweep, type SweepNotification } from './sweep.ts';

const NOW = new Date('2026-12-05T12:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

let nextRef = 100;

function message(over: Partial<RecordedMessage> = {}): RecordedMessage {
  return {
    id: crypto.randomUUID(),
    channel: 'telegram',
    address: '-1007',
    chatKind: 'group',
    userId: null,
    shelf: 'dispatcher',
    state: null,
    locationId: null,
    printerIds: [],
    notificationIds: [],
    proposalId: null,
    rang: false,
    ref: String(nextRef++),
    sentAt: hoursAgo(25),
    editedAt: null,
    removedAt: null,
    ...over,
  };
}

interface Setup {
  messages: RecordedMessage[];
  /** `closedMessages` of each chat by address; `remove` when not named. */
  chats?: Record<string, 'leave' | 'mark' | 'remove'>;
  notifications?: SweepNotification[];
  isHead?: (message: RecordedMessage) => boolean;
  /** Refs whose delete the channel refuses; `gone` says the message is gone for good. */
  refused?: Record<string, 'gone' | 'other'>;
}

async function sweep(setup: Setup) {
  const removedInChat: string[] = [];
  const recorded: string[] = [];
  const errors: unknown[] = [];
  let reads = 0;
  const s = new Sweep<string>({
    record: {
      editable: async () => setup.messages,
      removed: (_address, ref) => recorded.push(String(ref)),
    },
    links: {
      get: async (address) =>
        ({ address, closedMessages: setup.chats?.[address] ?? 'remove' }) as ChannelLink,
    },
    notifications: async () => {
      reads += 1;
      return setup.notifications ?? [];
    },
    remove: async (_address, ref) => {
      const refusal = setup.refused?.[ref];
      if (refusal !== undefined) throw new Error(refusal);
      removedInChat.push(ref);
    },
    refOf: (ref) => ref,
    gone: (error) => (error as Error).message === 'gone',
    ...(setup.isHead === undefined ? {} : { isHead: setup.isHead }),
    clock: new FakeClock(NOW),
    onError: (error) => errors.push(error),
  });
  await s.sweep();
  return { removedInChat, recorded, errors, reads };
}

describe('Sweep (sent message rules, 12.4af)', () => {
  it('deletes a message with nothing to close a day after it was sent, and records it', async () => {
    const backOnline = message({ sentAt: hoursAgo(25) });
    const fresh = message({ sentAt: hoursAgo(23) });
    const { removedInChat, recorded, reads } = await sweep({ messages: [backOnline, fresh] });
    expect(removedInChat).toEqual([backOnline.ref]);
    expect(recorded).toEqual([backOnline.ref]);
    // Nothing it looked at carried notifications, so it did not ask for them.
    expect(reads).toBe(0);
  });

  it('leaves the messages of a chat that leaves or marks them', async () => {
    const leaving = message({ address: '701' });
    const marking = message({ address: '702' });
    const { removedInChat } = await sweep({
      messages: [leaving, marking],
      chats: { '701': 'leave', '702': 'mark' },
    });
    expect(removedInChat).toEqual([]);
  });

  it('keeps a message whose notification still waits for a person, whatever its age', async () => {
    const waiting = crypto.randomUUID();
    const told = crypto.randomUUID();
    const cleared = crypto.randomUUID();
    const finished = message({ shelf: 'visit', notificationIds: [waiting] });
    const blockLifted = message({ shelf: 'dispatcher', notificationIds: [told] });
    const closed = message({ shelf: 'visit', notificationIds: [cleared] });
    const unknown = message({ shelf: 'visit', notificationIds: [crypto.randomUUID()] });
    const { removedInChat, reads } = await sweep({
      messages: [finished, blockLifted, closed, unknown],
      notifications: [
        { id: waiting, kind: 'print_finished', closedAt: null },
        // A kind that tells of something that happened never closes: nothing waits on it.
        { id: told, kind: 'print_block_lifted', closedAt: null },
        { id: cleared, kind: 'print_finished', closedAt: hoursAgo(20) },
      ],
    });
    expect(removedInChat).toEqual([blockLifted.ref, closed.ref]);
    expect(reads).toBe(1);
  });

  it('keeps a visit message while its visit is current, and deletes one that is over', async () => {
    const current = ['planned', 'time_to_go', 'on_the_way', 'postponed'] as const;
    const kept = current.map((state) => message({ shelf: 'visit', state }));
    const over = message({ shelf: 'visit', state: 'done' });
    const farewell = message({ shelf: 'visit', state: 'farewell', address: '703' });
    const { removedInChat } = await sweep({ messages: [...kept, over, farewell] });
    expect(removedInChat).toEqual([over.ref, farewell.ref]);
  });

  it('keeps the newest day head of each chat and deletes the older ones', async () => {
    const isHead = (m: RecordedMessage) => m.shelf === 'visit' && m.state === null;
    const yesterday = message({ shelf: 'visit', sentAt: hoursAgo(29) });
    const today = message({ shelf: 'visit', sentAt: hoursAgo(5) });
    const lonely = message({ shelf: 'visit', sentAt: hoursAgo(30), address: '-1008' });
    const { removedInChat } = await sweep({ messages: [yesterday, today, lonely], isHead });
    expect(removedInChat).toEqual([yesterday.ref]);
  });

  it('records a message the channel says is gone, and tries another refusal again later', async () => {
    const gone = message();
    const failing = message();
    const { recorded, errors } = await sweep({
      messages: [gone, failing],
      refused: { [gone.ref]: 'gone', [failing.ref]: 'other' },
    });
    expect(recorded).toEqual([gone.ref]);
    expect(errors).toHaveLength(1);
  });
});
