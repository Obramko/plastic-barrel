import type { Presence } from '@plastic-barrel/core';
import type { ChannelMessage, NotificationRecord } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import { afterBreak, greetingHead, stillGreeting, stretchAt, whileNobodyOf } from './greetings.ts';

const at = (hhmm: string) => new Date(`2026-10-26T${hhmm}:00Z`);
const farm = 'farm';

function stretch(userId: string, from: string, to: string): Presence {
  return { locationId: farm, userId, from: at(from), to: at(to) };
}

function message(state: ChannelMessage['state'], sent: string, removed = false): ChannelMessage {
  return {
    id: `${state}-${sent}`,
    channel: 'telegram',
    address: '4001',
    chatKind: 'private',
    userId: 'ann',
    shelf: 'visit',
    state,
    locationId: farm,
    printerIds: [],
    notificationIds: [],
    rang: state === 'time_to_go',
    ref: sent,
    sentAt: at(sent),
    editedAt: null,
    removedAt: removed ? at(sent) : null,
  };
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
    recipientIds: null,
    toGroupChats: true,
    toPrivateChats: true,
    privateChatIds: [],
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
    expect(stillGreeting([])).toBe(true);
    expect(stillGreeting([message('planned', '08:00')])).toBe(true);
    expect(stillGreeting([message('time_to_go', '08:00')])).toBe(true);
    expect(stillGreeting([message('on_the_way', '08:00')])).toBe(true);
    // The planned greeting made way for the call: the call carries the greeting on.
    expect(stillGreeting([message('planned', '08:00', true), message('time_to_go', '08:40')])).toBe(
      true,
    );
  });

  it('her second message has no greeting', () => {
    expect(stillGreeting([message('done', '08:00')])).toBe(false);
    expect(stillGreeting([message('time_to_go', '08:00'), message('time_to_go', '09:30')])).toBe(
      false,
    );
    expect(stillGreeting([message('time_to_go', '08:00', true)])).toBe(false);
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
});
