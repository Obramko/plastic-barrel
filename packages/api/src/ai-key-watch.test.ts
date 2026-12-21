import {
  type CloseReason,
  FakeClock,
  type FarmNotification,
  type NotificationKind,
  TextModelError,
  type TextModelFailure,
} from '@plastic-barrel/core';
import type { AiConnection } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import { AiKeyWatch } from './ai-key-watch.ts';

const DAY = 86_400_000;
const ZONE = 'Etc/GMT-3';

function connection(id: string, change: Partial<AiConnection> = {}): AiConnection {
  return {
    id,
    name: `Tabby ${id}`,
    preset: 'openrouter',
    kind: 'openai',
    baseUrl: 'https://ai.example/v1',
    model: 'tabby-1',
    acceptsImages: false,
    hasKey: true,
    checkedAt: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    keyValidUntil: null,
    keyRejectedAt: null,
    ...change,
  };
}

interface Announced {
  kind: NotificationKind;
  reason: string | null;
  audience: { recipientIds: string[] | null; toGroupChats: boolean; toPrivateChats?: boolean };
  name: string | undefined;
  detail: string | null | undefined;
}

function setup(start: string, rows: AiConnection[], uses = new Map<string, string>()) {
  const clock = new FakeClock(new Date(start));
  const connections = new Map(rows.map((row) => [row.id, row]));
  const notifications: FarmNotification[] = [];
  const announced: Announced[] = [];
  const closed: Array<{ kind: string; id: string; reason: CloseReason }> = [];
  const probed: string[] = [];
  let probe: (id: string) => void = () => {};
  const farm = {
    async announce(
      kind: NotificationKind,
      reason: string | null,
      audience: Announced['audience'],
      about: { name?: string; detail?: string | null },
    ) {
      announced.push({ kind, reason, audience, name: about.name, detail: about.detail });
      const notification = {
        id: `n${notifications.length + 1}`,
        kind,
        reason,
        printerId: null,
        printerName: about.name ?? '',
        detail: about.detail ?? null,
        createdAt: clock.now(),
        closedAt: null,
        closedReason: null,
      } as unknown as FarmNotification;
      notifications.push(notification);
      return notification;
    },
    async closeAbout(
      kind: NotificationKind,
      _printerId: string | null,
      reason: CloseReason,
      matches: (n: FarmNotification) => boolean = () => true,
    ) {
      for (const n of notifications) {
        if (n.kind !== kind || n.closedAt !== null || !matches(n)) continue;
        Object.assign(n, { closedAt: clock.now(), closedReason: reason });
        closed.push({ kind, id: n.id, reason });
      }
    },
    openFarmNotifications(kind: NotificationKind) {
      return notifications.filter((n) => n.kind === kind && n.closedAt === null);
    },
  };
  const deps = {
    connections: {
      list: async () => [...connections.values()],
      uses: async () => uses,
      config: async (id: string) =>
        connections.has(id)
          ? { kind: 'openai' as const, baseUrl: 'https://ai.example/v1', model: 'm', key: id }
          : null,
      markChecked: async (id: string, at: Date) => {
        const row = connections.get(id);
        if (row) connections.set(id, { ...row, checkedAt: at, keyRejectedAt: null });
      },
      markRejected: async (id: string, at: Date) => {
        const row = connections.get(id);
        if (row && row.keyRejectedAt === null) connections.set(id, { ...row, keyRejectedAt: at });
      },
    },
    farm,
    people: async () => ['whiskers'],
    probe: async (config: { key: string | null }) => {
      probed.push(config.key ?? '');
      probe(config.key ?? '');
    },
    clock,
    zone: async () => ZONE,
    onError: (error: unknown) => {
      throw error;
    },
  };
  const watch = () => new AiKeyWatch(deps);
  return {
    clock,
    connections,
    notifications,
    announced,
    closed,
    probed,
    watch,
    failWith: (failure: TextModelFailure | null) => {
      probe = () => {
        if (failure !== null) throw new TextModelError(failure, 'no');
      };
    },
  };
}

describe('AiKeyWatch reminders', () => {
  it('reminds a month before the date once, for the settings managers only, in the app', async () => {
    const t = setup('2027-02-18T09:00:00Z', [connection('c1', { keyValidUntil: '2027-03-21' })]);
    const watch = t.watch();
    await watch.pass();
    expect(t.announced).toEqual([]);
    t.clock.advance(DAY);
    await watch.pass();
    await watch.pass();
    expect(t.announced).toEqual([
      {
        kind: 'ai_key_expiring',
        reason: 'c1',
        audience: { recipientIds: ['whiskers'], toGroupChats: false, toPrivateChats: false },
        name: 'Tabby c1',
        detail: '2027-03-21',
      },
    ]);
  });

  it('renews the reminder a week before the date, after a restart too', async () => {
    const t = setup(
      '2027-02-19T09:00:00Z',
      [connection('c1', { keyValidUntil: '2027-03-21' })],
      new Map([['colour_suggestions', 'c1']]),
    );
    await t.watch().pass();
    t.clock.set(new Date('2027-03-14T09:00:00Z'));
    await t.watch().pass();
    expect(t.announced.map((a) => [a.kind, a.detail])).toEqual([
      ['ai_key_expiring', '2027-03-21 colour_suggestions'],
      ['ai_key_expiring', '2027-03-21 colour_suggestions'],
    ]);
    expect(t.closed).toEqual([{ kind: 'ai_key_expiring', id: 'n1', reason: 'reminded_again' }]);
  });

  it('tells once of a date already past', async () => {
    const t = setup('2027-04-01T09:00:00Z', [connection('c1', { keyValidUntil: '2027-03-21' })]);
    const watch = t.watch();
    await watch.pass();
    t.clock.advance(3 * DAY);
    await watch.pass();
    expect(t.announced).toHaveLength(1);
  });

  it('says nothing for a connection without a key or without a date', async () => {
    const t = setup('2027-03-20T09:00:00Z', [
      connection('keyless', { hasKey: false, keyValidUntil: '2027-03-21' }),
      connection('dateless'),
    ]);
    await t.watch().pass();
    expect(t.announced).toEqual([]);
  });

  it('closes the reminders of a key replaced or removed', async () => {
    const t = setup('2027-03-20T09:00:00Z', [
      connection('c1', { keyValidUntil: '2027-03-21' }),
      connection('c2', { keyValidUntil: '2027-03-22' }),
      connection('c3', { keyValidUntil: '2027-03-23' }),
    ]);
    const watch = t.watch();
    await watch.pass();
    t.connections.set('c1', connection('c1', { keyValidUntil: '2028-01-01' }));
    await watch.keyChanged('c1');
    t.connections.delete('c2');
    await watch.removed('c2');
    t.connections.delete('c3');
    await watch.pass();
    expect(t.closed).toEqual([
      { kind: 'ai_key_expiring', id: 'n1', reason: 'key_replaced' },
      { kind: 'ai_key_expiring', id: 'n2', reason: 'connection_removed' },
      { kind: 'ai_key_expiring', id: 'n3', reason: 'connection_removed' },
    ]);
    expect(t.announced).toHaveLength(3);
  });
});

describe('AiKeyWatch daily check', () => {
  const used = new Map([['colour_suggestions', 'c1']]);

  it('checks a picked key once a day and leaves an unpicked one alone', async () => {
    const t = setup('2027-03-01T09:00:00Z', [connection('c1'), connection('c2')], used);
    t.failWith(null);
    const watch = t.watch();
    await watch.pass();
    t.clock.advance(23 * 3_600_000);
    await watch.pass();
    expect(t.probed).toEqual(['c1']);
    t.clock.advance(3_600_000);
    await watch.pass();
    expect(t.probed).toEqual(['c1', 'c1']);
    expect(t.connections.get('c1')?.checkedAt).toEqual(t.clock.now());
  });

  it('tells once that the key is rejected, since its first failure, and closes the reminder', async () => {
    const t = setup(
      '2027-03-15T09:00:00Z',
      [connection('c1', { keyValidUntil: '2027-03-21' })],
      used,
    );
    t.failWith('key_rejected');
    const watch = t.watch();
    await watch.pass();
    t.clock.advance(DAY);
    await watch.pass();
    expect(t.announced.map((a) => [a.kind, a.detail])).toEqual([
      ['ai_key_expiring', '2027-03-21 colour_suggestions'],
      ['ai_key_rejected', '2027-03-15 colour_suggestions'],
    ]);
    expect(t.closed).toEqual([{ kind: 'ai_key_expiring', id: 'n1', reason: 'key_rejected' }]);
    expect(t.connections.get('c1')?.keyRejectedAt).toEqual(new Date('2027-03-15T09:00:00Z'));
  });

  it('takes a passing failure for nothing', async () => {
    const t = setup('2027-03-01T09:00:00Z', [connection('c1')], used);
    t.failWith('unreachable');
    await t.watch().pass();
    expect(t.announced).toEqual([]);
    expect(t.connections.get('c1')?.keyRejectedAt).toBeNull();
  });

  it('closes the notice when a check works again, manual or daily', async () => {
    const t = setup('2027-03-01T09:00:00Z', [connection('c1')], used);
    const watch = t.watch();
    await watch.recordCheck('c1', { ok: false, failure: 'key_rejected' });
    expect(t.announced.map((a) => a.kind)).toEqual(['ai_key_rejected']);
    await watch.pass();
    expect(t.probed).toEqual([]);
    await watch.recordCheck('c1', { ok: true });
    expect(t.closed).toEqual([{ kind: 'ai_key_rejected', id: 'n1', reason: 'key_works' }]);
    expect(t.connections.get('c1')?.keyRejectedAt).toBeNull();
  });
});
