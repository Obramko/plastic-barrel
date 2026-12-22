import { groupRouting } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import type { FarmEvent } from './events-client.ts';
import { groupsFor, otherPlace } from './group-chats.ts';
import { type ChannelLink, DEFAULT_GROUP_SETTINGS } from './links.ts';

const CATTERY = 'cattery';
const WORKSHOP = 'workshop';

function group(
  address: string,
  locationId: string | null,
  options: Partial<ChannelLink> = {},
  settings: Partial<NonNullable<ChannelLink['settings']>> = {},
): ChannelLink {
  return {
    address,
    userId: 'whiskers',
    username: 'whiskers',
    permissions: ['notifications.view', 'printers.view'],
    locale: null,
    chatKind: 'group',
    notify: true,
    actor: null,
    title: null,
    settings: { ...DEFAULT_GROUP_SETTINGS, dayThread: 'off', locationId, ...settings },
    language: 'en',
    timeZone: 'UTC',
    groupS: 0,
    closedMessages: 'leave',
    quiet: {
      stretches: [],
      dangerRings: true,
      modes: DEFAULT_GROUP_SETTINGS.quiet.modes,
      reports: [],
    },
    routing: groupRouting({}),
    ...options,
  };
}

function event(kind: string, locationIds: string[] | null, reason: string | null = null) {
  return {
    id: 'n1',
    kind,
    printerId: null,
    printerName: 'Mittens',
    reason,
    shelf: 'now',
    locationIds,
    createdAt: '2026-10-26T04:00:00.000Z',
  } satisfies FarmEvent;
}

const danger = (locationIds: string[] | null) =>
  event('printer_warning', locationIds, 'driver_overheated');
const told = (about: FarmEvent, links: ChannelLink[]) =>
  groupsFor(about, links).groups.map((link) => link.address);

const nameOf = async (id: string) => (id === WORKSHOP ? 'Workshop' : 'Cattery');
const cattery = group('cattery', CATTERY);
const workshop = group('workshop', WORKSHOP);
const everywhere = group('everywhere', null);

describe('groupsFor (group chat location spec)', () => {
  it('gives a location’s notification to its group and to the group of every location', () => {
    expect(told(event('print_paused', [WORKSHOP]), [cattery, workshop, everywhere])).toEqual([
      'workshop',
      'everywhere',
    ]);
  });

  it('gives news about the whole farm to every group', () => {
    // An older server says no location.
    const { locationIds: _, ...unsaid } = danger(null);
    for (const about of [event('clearing_hold_set', null), unsaid]) {
      expect(told(about, [cattery, workshop, everywhere])).toEqual([
        'cattery',
        'workshop',
        'everywhere',
      ]);
    }
  });

  it('leaves private chats and what stays out of group chats alone', () => {
    const nala = { ...cattery, address: 'nala', chatKind: 'private' as const, settings: null };
    expect(told(danger([CATTERY]), [nala, cattery])).toEqual(['cattery']);
    expect(told({ ...danger([CATTERY]), toGroupChats: false }, [cattery])).toEqual([]);
  });

  it('keeps an ordinary notification of a location no group follows out of the others', () => {
    expect(told(event('print_paused', [WORKSHOP]), [cattery])).toEqual([]);
  });

  it('gives danger at a location no group follows to every group', () => {
    const other = group('other', 'barn');
    expect(groupsFor(danger([WORKSHOP]), [cattery, other])).toEqual({
      groups: [cattery, other],
      own: false,
    });
    expect(groupsFor(danger([WORKSHOP]), [cattery, workshop])).toEqual({
      groups: [workshop],
      own: true,
    });
  });

  it('does not count a group that follows the location but would not hear', () => {
    const off = groupRouting({ shelves: { now: 'off' } });
    const deaf = [
      group('deaf', WORKSHOP, { notify: false }),
      group('deaf', WORKSHOP, { permissions: [] }),
      group('deaf', WORKSHOP, { routing: off }),
      group('deaf', WORKSHOP, {}, { dayThread: 'on', replies: ['time_to_go'] }),
    ];
    for (const link of deaf) expect(told(danger([WORKSHOP]), [cattery, link])).toContain('cattery');
    const threaded = group('threaded', WORKSHOP, {}, { dayThread: 'on', replies: ['danger'] });
    expect(told(danger([WORKSHOP]), [cattery, threaded])).toEqual(['threaded']);
  });

  it('gives a print block of a location no group follows to every group', () => {
    expect(told(event('print_block_set', [WORKSHOP]), [cattery])).toEqual(['cattery']);
    expect(told(event('print_block_set', [WORKSHOP]), [cattery, workshop])).toEqual(['workshop']);
  });
});

describe('otherPlace (group chat location spec 3)', () => {
  it('names the location of danger for a group that follows another one', async () => {
    expect(await otherPlace(cattery, danger([WORKSHOP]), nameOf)).toBe('Workshop');
  });

  it('names nothing in the location’s own group, a group of every location and a private chat', async () => {
    const nala = { ...cattery, chatKind: 'private' as const, settings: null };
    for (const link of [workshop, everywhere, nala]) {
      expect(await otherPlace(link, danger([WORKSHOP]), nameOf)).toBeNull();
    }
    expect(await otherPlace(cattery, danger(null), nameOf)).toBeNull();
  });

  it('names nothing for what is no danger, such as a print block', async () => {
    expect(await otherPlace(cattery, event('print_block_set', [WORKSHOP]), nameOf)).toBeNull();
  });

  it('lets danger go out without the name when the name cannot be read', async () => {
    const lost = async () => {
      throw new Error('the farm did not answer');
    };
    expect(await otherPlace(cattery, danger([WORKSHOP]), lost)).toBeNull();
    expect(await otherPlace(cattery, danger([WORKSHOP]), async () => null)).toBeNull();
    expect(await otherPlace(cattery, danger([WORKSHOP]), undefined)).toBeNull();
  });
});
