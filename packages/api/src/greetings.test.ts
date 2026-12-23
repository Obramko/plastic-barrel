import type { Presence } from '@plastic-barrel/core';
import type { ChannelMessage, NotificationRecord } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import {
  afterBreak,
  emptySince,
  greetingHead,
  greetingSentAt,
  raisedWhileEmpty,
  stillGreeting,
  stretchAt,
  whileNobodyOf,
} from './greetings.ts';

const at = (hhmm: string) => new Date(`2026-10-26T${hhmm}:00Z`);
const farm = 'farm';

function stretch(userId: string, from: string, to: string): Presence {
  return { locationId: farm, userId, from: at(from), to: at(to) };
}

const DAY = 24 * 3_600_000;

/** A visit message sent at `sent`, removed at `removed` when given. */
function message(
  state: ChannelMessage['state'],
  sent: string,
  removed: string | null = null,
  locationId = farm,
): ChannelMessage {
  return {
    id: `${state}-${sent}`,
    channel: 'telegram',
    address: '4001',
    chatKind: 'private',
    userId: 'ann',
    shelf: 'visit',
    state,
    locationId,
    printerIds: [],
    notificationIds: [],
    proposalId: null,
    rang: state === 'time_to_go',
    ref: sent,
    sentAt: at(sent),
    editedAt: null,
    removedAt: removed === null ? null : at(removed),
  };
}

/** A Now message, such as a paused print, sent at `sent`. */
function notice(sent: string): ChannelMessage {
  return { ...message(null, sent), id: `now-${sent}`, shelf: 'now', locationId: null, rang: true };
}

function held(
  printerId: string,
  kind: string,
  createdAt: string,
  detail: string | null = null,
): NotificationRecord {
  return {
    id: `${printerId}-${createdAt}`,
    kind,
    printerId,
    printerName: printerId,
    reason: null,
    hold: null,
    bed: null,
    upload: null,
    blockId: null,
    runId: null,
    recipientIds: null,
    toGroupChats: true,
    toPrivateChats: true,
    privateChatIds: [],
    locationIds: null,
    shelf: 'now',
    held: true,
    deliverAt: null,
    detail,
    createdAt: at(createdAt),
    readAt: null,
    closedAt: null,
    closedReason: null,
  };
}

describe('the greeting (notifications design 5.8)', () => {
  it('finds the stretch that holds now, with the person’s tolerance', () => {
    const presence = [stretch('ann', '08:00', '12:00'), stretch('ann', '13:00', '18:00')];
    expect(stretchAt(presence, 'ann', farm, at('12:10'), 20 * 60)?.from).toEqual(at('08:00'));
    expect(stretchAt(presence, 'ann', farm, at('12:30'), 20 * 60)).toBeNull();
    expect(stretchAt(presence, 'ann', farm, at('13:05'), 20 * 60)?.from).toEqual(at('13:00'));
    expect(stretchAt(presence, 'bob', farm, at('09:00'), 20 * 60)).toBeNull();
  });

  it('a stretch after lunch goes on from the morning and is not greeted again', () => {
    const lunch = stretch('ann', '12:00', '13:00');
    expect(afterBreak(stretch('ann', '13:00', '18:00'), [lunch])).toBe(true);
    expect(afterBreak(stretch('ann', '08:00', '12:00'), [lunch])).toBe(false);
    expect(afterBreak(stretch('bob', '13:00', '18:00'), [lunch])).toBe(false);
  });

  it('greets in the first message of the stretch and keeps it while that message lasts', () => {
    expect(stillGreeting([], farm)).toBe(true);
    expect(stillGreeting([message('planned', '08:00')], farm)).toBe(true);
    expect(stillGreeting([message('time_to_go', '08:00')], farm)).toBe(true);
    expect(stillGreeting([message('on_the_way', '08:00')], farm)).toBe(true);
    // Later messages leave the greeting on the first one.
    expect(stillGreeting([message('planned', '08:00'), notice('08:41')], farm)).toBe(true);
    // The planned greeting made way for a call that rang: the call carries the greeting on.
    expect(
      stillGreeting([message('planned', '08:00', '08:40'), message('time_to_go', '08:40')], farm),
    ).toBe(true);
  });

  it('greets nobody once anything else went to the chat first', () => {
    expect(stillGreeting([notice('08:41')], farm)).toBe(false);
    expect(stillGreeting([notice('08:41'), message('planned', '10:15')], farm)).toBe(false);
    expect(stillGreeting([message('planned', '08:00', null, 'attic')], farm)).toBe(false);
  });

  it('her second message has no greeting', () => {
    expect(stillGreeting([message('done', '08:00')], farm)).toBe(false);
    expect(stillGreeting([message('farewell', '08:00')], farm)).toBe(false);
    // A new call took the place of the first one.
    expect(
      stillGreeting(
        [message('time_to_go', '08:00', '09:30'), message('time_to_go', '09:30')],
        farm,
      ),
    ).toBe(false);
    expect(stillGreeting([message('time_to_go', '08:00', '08:10')], farm)).toBe(false);
  });

  it('a greeting taken away stays away, so it never comes back between polls', () => {
    // The planned greeting was removed with nothing in its place: the chat saw it, it is spent.
    expect(stillGreeting([message('planned', '08:00', '08:01')], farm)).toBe(false);
    // A call that rang long after is not the one that took the greeting's place.
    expect(
      stillGreeting([message('planned', '08:00', '08:01'), message('time_to_go', '10:45')], farm),
    ).toBe(false);
  });

  it('the head follows the message that holds the greeting, or now while none does', () => {
    expect(greetingSentAt([], farm)).toBeNull();
    expect(greetingSentAt([message('planned', '14:00')], farm)).toEqual(at('14:00'));
    expect(greetingSentAt([message('planned', '11:50'), notice('12:41')], farm)).toEqual(
      at('11:50'),
    );
    // The call that took the planned greeting's place holds it now.
    expect(
      greetingSentAt([message('planned', '11:50', '12:10'), message('time_to_go', '12:10')], farm),
    ).toEqual(at('12:10'));
    expect(greetingSentAt([notice('08:41')], farm)).toBeNull();
  });

  it('the location is empty since the last stretch there ended', () => {
    const presence = [
      stretch('bob', '19:00', '23:00'),
      stretch('ann', '01:00', '03:00'),
      { ...stretch('ann', '00:00', '23:59'), userId: null },
      stretch('ann', '08:00', '18:00'),
    ];
    const morning = stretch('ann', '08:00', '18:00');
    expect(emptySince(presence, morning)).toEqual(at('03:00'));
    expect(emptySince([morning], morning)).toEqual(new Date(at('08:00').getTime() - 7 * DAY));
  });

  it('the head follows the local time the stretch began', () => {
    expect(greetingHead(at('08:00'), 'UTC')).toBe('morning');
    expect(greetingHead(at('12:00'), 'UTC')).toBe('afternoon');
    expect(greetingHead(at('19:00'), 'UTC')).toBe('evening');
    // 19:00 in Tokyo is 10:00 UTC.
    expect(greetingHead(at('10:00'), 'Asia/Tokyo')).toBe('evening');
  });

  it('joins what went to nobody by cause, oldest first, for the location’s printers', () => {
    const names = new Map([
      ['whiskers', { name: 'Whiskers', locationId: farm }],
      ['smokey', { name: 'Smokey', locationId: farm }],
      ['tiger', { name: 'Tiger', locationId: farm }],
      ['luna', { name: 'Luna', locationId: 'attic' }],
    ]);
    const mcu = 'Lost communication with MCU';
    const lines = whileNobodyOf(
      [
        held('whiskers', 'print_failed', '05:50', mcu),
        held('tiger', 'print_paused', '04:10'),
        held('smokey', 'print_failed', '05:50', mcu),
        held('luna', 'print_paused', '03:00'),
      ],
      names,
      farm,
    );
    expect(lines).toEqual([
      { kind: 'print_paused', reason: null, detail: null, printers: ['Tiger'], at: at('04:10') },
      {
        kind: 'print_failed',
        reason: null,
        detail: mcu,
        printers: ['Whiskers', 'Smokey'],
        at: at('05:50'),
      },
    ]);
  });

  it('something happened while the location was empty, even when it closed since', () => {
    const names = new Map([
      ['whiskers', { name: 'Whiskers', locationId: farm }],
      ['luna', { name: 'Luna', locationId: 'attic' }],
    ]);
    const offline = { ...held('whiskers', 'printer_offline', '04:00'), closedAt: at('04:30') };
    expect(raisedWhileEmpty([offline], names, farm, at('03:00'), at('08:00'))).toBe(true);
    // Before the location was empty, at another location, or after the stretch began.
    expect(raisedWhileEmpty([offline], names, farm, at('05:00'), at('08:00'))).toBe(false);
    expect(
      raisedWhileEmpty(
        [held('luna', 'print_paused', '04:00')],
        names,
        farm,
        at('03:00'),
        at('08:00'),
      ),
    ).toBe(false);
    expect(
      raisedWhileEmpty(
        [held('whiskers', 'print_paused', '08:30')],
        names,
        farm,
        at('03:00'),
        at('08:00'),
      ),
    ).toBe(false);
  });
});
