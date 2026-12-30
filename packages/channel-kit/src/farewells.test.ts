import { describe, expect, it } from 'vitest';
import {
  Apologies,
  type FarewellItem,
  Farewells,
  type FarewellsOptions,
  farewellText,
} from './farewells.ts';
import type { ChannelLink, LinkCache } from './links.ts';
import type { ChannelRecord, RecordedMessage } from './record.ts';

const LOCATION = '0b7c4a3e-1f2d-4c5b-9a8e-7d6c5b4a3f21';

function item(overrides: Partial<FarewellItem> = {}): FarewellItem {
  return {
    channel: 'telegram',
    address: '4001',
    language: 'en',
    timeZone: 'UTC',
    location: { id: LOCATION, name: 'Farm' },
    severalLocations: false,
    stretchFrom: '2026-11-17T08:00:00.000Z',
    until: '2026-11-17T22:20:00.000Z',
    waits: [
      {
        printerId: 'tiger',
        name: 'Tiger',
        readyAt: '2026-11-17T19:50:00.000Z',
        runout: false,
        anyMoment: false,
        until: '2026-11-18T08:00:00.000Z',
      },
      {
        printerId: 'mittens',
        name: 'Mittens',
        readyAt: '2026-11-18T01:30:00.000Z',
        runout: false,
        anyMoment: false,
        until: '2026-11-18T08:00:00.000Z',
      },
    ],
    printing: [{ printerId: 'luna', name: 'Luna', endsAt: '2026-11-18T07:40:00.000Z' }],
    next: { name: 'ann', at: '2026-11-18T08:00:00.000Z' },
    staying: [],
    ...overrides,
  };
}

function setup(options: Partial<FarewellsOptions> = {}) {
  let feed: FarewellItem[] = [];
  let next = 100;
  const sent: Array<{ ref: number; text: string; ring: boolean }> = [];
  const edits: Array<{ ref: number; text: string }> = [];
  const farewells = new Farewells({
    client: { GET: async () => ({ data: feed }) } as unknown as FarewellsOptions['client'],
    channel: 'telegram',
    links: { get: async () => ({ notify: true }) as ChannelLink } as unknown as LinkCache,
    send: async (_address, text, _rows, ring) => {
      next += 1;
      sent.push({ ref: next, text, ring });
      return next;
    },
    edit: async (_address, ref, text) => {
      edits.push({ ref, text });
    },
    clock: { now: () => new Date('2026-11-17T20:20:00.000Z') },
    ...options,
  });
  return {
    farewells,
    sent,
    edits,
    poll: async (items: FarewellItem[]) => {
      feed = items;
      await farewells.poll();
    },
  };
}

describe('the farewell (notifications design 5.8)', () => {
  it('says what waits, what prints on and who comes next', () => {
    expect(farewellText(item(), new Date('2026-11-17T20:20:00.000Z'))).toBe(
      [
        'That’s all for today, thank you. While nobody is here:',
        'Tiger waits until 08:00',
        'Mittens ends at 01:30 and waits until 08:00',
        'Luna prints until 07:40',
        'Next: ann at 08:00',
      ].join('\n'),
    );
  });

  it('with nobody expected and nothing going on', () => {
    const now = new Date('2026-11-17T20:20:00.000Z');
    expect(farewellText(item({ waits: [], printing: [], next: null }), now)).toBe(
      'That’s all for today, thank you.',
    );
    const alone = item({
      waits: [
        {
          printerId: 'mittens',
          name: 'Mittens',
          readyAt: '2026-11-18T01:30:00.000Z',
          runout: false,
          anyMoment: false,
          until: null,
        },
      ],
      printing: [],
      next: null,
    });
    expect(farewellText(alone, now)).toBe(
      'That’s all for today, thank you. While nobody is here:\nMittens ends at 01:30',
    );
  });

  it('says when a spool runs out in place of the print’s end', () => {
    const now = new Date('2026-11-17T20:20:00.000Z');
    const wait = {
      printerId: 'luna',
      name: 'Luna',
      readyAt: '2026-11-18T00:40:00.000Z',
      runout: true,
      anyMoment: false,
      until: '2026-11-18T08:00:00.000Z' as string | null,
    };
    const lineOf = (over: Partial<typeof wait>, language: 'en' | 'uk' = 'en') =>
      farewellText(item({ language, waits: [{ ...wait, ...over }], printing: [] }), now).split(
        '\n',
      )[1];
    expect(lineOf({})).toBe('Luna: the spool runs out around 00:40, then it waits until 08:00');
    expect(lineOf({ until: null })).toBe('Luna: the spool runs out around 00:40, then it waits');
    expect(lineOf({ anyMoment: true })).toBe(
      'Luna: the spool runs out any moment, then it waits until 08:00',
    );
    expect(lineOf({}, 'uk')).toBe(
      'Luna: котушка закінчиться близько 00:40, далі чекатиме до 08:00',
    );
  });

  it('names who stays on, not as coming next', () => {
    const now = new Date('2026-11-17T17:15:00.000Z');
    const staying = item({ waits: [], printing: [], staying: ['whiskers'], next: null });
    expect(farewellText(staying, now)).toBe(
      'That’s all for today, thank you.\nStill on site: whiskers',
    );
    const both = item({ waits: [], printing: [], staying: ['whiskers', 'socks'] });
    expect(farewellText({ ...both, language: 'uk' }, now)).toBe(
      ['На сьогодні все, дякую.', 'Ще на місці: whiskers, socks', 'Далі: ann о 08:00'].join('\n'),
    );
  });

  it('writes Ukrainian', () => {
    expect(farewellText(item({ language: 'uk' }), new Date('2026-11-17T20:20:00.000Z'))).toBe(
      [
        'На сьогодні все, дякую. Поки нікого не буде:',
        'Tiger чекатиме до 08:00',
        'Mittens закінчить о 01:30 і чекатиме до 08:00',
        'Luna друкує до 07:40',
        'Далі: ann о 08:00',
      ].join('\n'),
    );
  });

  it('goes out once, without a sound, and later changes edit it', async () => {
    const { sent, edits, poll } = setup();
    await poll([item()]);
    await poll([item()]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.ring).toBe(false);
    await poll([item({ printing: [] })]);
    expect(edits).toEqual([{ ref: 101, text: expect.not.stringContaining('Luna') }]);
  });

  it('stays when the feed no longer lists it, and a new stretch says goodbye again', async () => {
    const { sent, poll } = setup();
    await poll([item()]);
    await poll([]);
    await poll([item()]);
    expect(sent).toHaveLength(1);
    await poll([item({ stretchFrom: '2026-11-18T08:00:00.000Z' })]);
    expect(sent).toHaveLength(2);
  });

  it('records it as a farewell, and a restart edits the one sent before', async () => {
    const recorded: unknown[] = [];
    const record = {
      sent: (_address: string, _ref: number, about: unknown) => recorded.push(about),
      edited: () => {},
      editable: async () =>
        [
          {
            address: '4001',
            shelf: 'visit',
            state: 'farewell',
            locationId: LOCATION,
            ref: '77',
            sentAt: '2026-11-17T20:20:00.000Z',
            removedAt: null,
          },
        ] as unknown as RecordedMessage[],
    } as unknown as ChannelRecord;
    const { farewells, sent, edits, poll } = setup({ record });
    await farewells.start();
    await farewells.stop();
    await poll([item({ printing: [] })]);
    expect(sent).toEqual([]);
    expect(edits[0]?.ref).toBe(77);
    const fresh = setup({ record });
    await fresh.poll([item()]);
    expect(recorded.at(-1)).toMatchObject({
      shelf: 'visit',
      state: 'farewell',
      locationId: LOCATION,
    });
  });

  it('a farewell owes its chat an apology until the shift ends, taken once', () => {
    let now = new Date('2026-11-17T20:40:00.000Z');
    const apologies = new Apologies({ now: () => now });
    apologies.owe('4001', new Date('2026-11-17T22:20:00.000Z'));
    expect(apologies.take('4002')).toBe(false);
    expect(apologies.take('4001')).toBe(true);
    expect(apologies.take('4001')).toBe(false);
    apologies.owe('4001', new Date('2026-11-17T22:20:00.000Z'));
    now = new Date('2026-11-17T22:21:00.000Z');
    expect(apologies.take('4001')).toBe(false);
  });

  it('sending the farewell owes the chat its apology', async () => {
    const apologies = new Apologies({ now: () => new Date('2026-11-17T20:40:00.000Z') });
    const { poll } = setup({ apologies });
    await poll([item()]);
    expect(apologies.take('4001')).toBe(true);
    await poll([item({ printing: [] })]);
    expect(apologies.take('4001')).toBe(false);
  });
});
