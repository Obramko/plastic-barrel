import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let ann: string;
let annId: string;
let bobId: string;
let extension: string;
let farmId: string;

const MITTENS = '00000000-0000-4000-8000-000000000001';
const annChat = '7001';
const bobChat = '7002';
const groupChat = '-7003';

const call = (
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  auth: { session: string } | { token: string },
  body?: object,
) =>
  t.app.inject({
    method,
    url,
    ...('session' in auth
      ? { cookies: { pb_session: auth.session } }
      : { headers: { authorization: `Bearer ${auth.token}` } }),
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });

const asExtension = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: object) =>
  call(method, url, { token: extension }, body);

async function link(session: string, address: string, chatKind: 'private' | 'group') {
  const code = await call('POST', '/api/channel-links/codes', { session }, { channel: 'telegram' });
  const redeemed = await asExtension('POST', '/api/channel-links/redeem', {
    channel: 'telegram',
    address,
    code: code.json().code,
    chatKind,
  });
  expect(redeemed.statusCode).toBe(200);
}

const sent = (address: string, body: object = {}) =>
  asExtension('POST', '/api/channel-links/telegram/messages', {
    address,
    shelf: 'now',
    printerIds: [MITTENS],
    notificationIds: [],
    rang: true,
    ref: '1',
    ...body,
  });

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  annId = (await t.createUser('ann', 'meow-meow', ['operator'])).id;
  bobId = (await t.createUser('bob', 'mrrp-mrrp', ['operator'])).id;
  admin = await t.login('whiskers', 'purr-purr');
  ann = await t.login('ann', 'meow-meow');
  const bob = await t.login('bob', 'mrrp-mrrp');
  const token = await call(
    'POST',
    '/api/tokens',
    { session: admin },
    {
      name: 'telegram',
      permissions: ['channels.link'],
    },
  );
  extension = token.json().token;
  await link(ann, annChat, 'private');
  await link(bob, bobChat, 'private');
  await link(ann, groupChat, 'group');
  farmId = (await t.locations.list())[0]?.id ?? '';
});

afterAll(async () => {
  await t?.close();
});

describe('the record of sent messages', () => {
  it('records a message with the chat’s person, its shelf, printers and ring', async () => {
    const response = await sent(annChat, {
      shelf: 'visit',
      state: 'time_to_go',
      locationId: farmId,
      ref: '11',
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().message).toMatchObject({
      channel: 'telegram',
      address: annChat,
      chatKind: 'private',
      userId: annId,
      shelf: 'visit',
      state: 'time_to_go',
      locationId: farmId,
      printerIds: [MITTENS],
      rang: true,
      ref: '11',
      sentAt: t.clock.now().toISOString(),
      editedAt: null,
      removedAt: null,
    });
  });

  it('a group chat has no person', async () => {
    const response = await sent(groupChat, { ref: '12' });
    expect(response.json().message).toMatchObject({ chatKind: 'group', userId: null });
  });

  it('a chat that is not linked is 404', async () => {
    const response = await sent('7999');
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('link_not_found');
  });

  it('an edit sets edited_at, and a removal removed_at', async () => {
    const { id } = (await sent(annChat, { ref: '13' })).json().message;
    t.clock.advance(60_000);
    const edited = await asExtension('PATCH', `/api/channel-links/telegram/messages/${id}`, {
      edited: true,
      printerIds: [],
    });
    expect(edited.statusCode).toBe(204);
    t.clock.advance(60_000);
    await asExtension('PATCH', `/api/channel-links/telegram/messages/${id}`, { removed: true });
    const stored = await t.database.db
      .selectFrom('channel_messages')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(stored).toMatchObject({
      edited_at: new Date(t.clock.now().getTime() - 60_000),
      removed_at: t.clock.now(),
      printer_ids: [],
    });
  });

  it('an edit of an unknown message, or of another channel’s, is 404', async () => {
    const { id } = (await sent(annChat, { ref: '14' })).json().message;
    const other = await asExtension('PATCH', `/api/channel-links/mail/messages/${id}`, {
      edited: true,
    });
    expect(other.statusCode).toBe(404);
    const unknown = await asExtension(
      'PATCH',
      '/api/channel-links/telegram/messages/00000000-0000-4000-8000-000000000000',
      { edited: true },
    );
    expect(unknown.statusCode).toBe(404);
  });

  it('lists the channel’s editable messages of the last 48 hours', async () => {
    const old = (await sent(annChat, { ref: '15' })).json().message.id;
    t.clock.advance(49 * 3_600_000);
    const fresh = (await sent(annChat, { ref: '16' })).json().message.id;
    const listed = await asExtension('GET', '/api/channel-links/telegram/messages');
    expect(listed.statusCode).toBe(200);
    const ids = listed.json().messages.map((m: { id: string }) => m.id);
    expect(ids).toContain(fresh);
    expect(ids).not.toContain(old);
    const since = new Date(t.clock.now().getTime() - 50 * 3_600_000).toISOString();
    const longer = await asExtension('GET', `/api/channel-links/telegram/messages?since=${since}`);
    expect(longer.json().messages.map((m: { id: string }) => m.id)).toContain(old);
  });

  it('gives back which proposal a message shows', async () => {
    const proposalId = '00000000-0000-4000-8000-0000000000cc';
    const shown = await sent(annChat, { shelf: 'reply', ref: 'card', proposalId });
    expect(shown.statusCode, shown.body).toBe(201);
    await sent(annChat, { ref: 'other' });
    const { messages } = (await asExtension('GET', '/api/channel-links/telegram/messages')).json();
    const of = (ref: string) =>
      messages.find((one: { ref: string }) => one.ref === ref)?.proposalId;
    expect(of('card')).toBe(proposalId);
    expect(of('other')).toBeNull();
  });
});

describe('the record of presses', () => {
  it('a press keeps the message it was on and the person who pressed', async () => {
    const { id } = (await sent(groupChat, { ref: '21' })).json().message;
    const pressed = await asExtension('POST', '/api/channel-links/telegram/presses', {
      address: groupChat,
      from: bobChat,
      ref: '21',
      action: 'on_my_way',
    });
    expect(pressed.statusCode).toBe(201);
    expect(pressed.json().press).toMatchObject({
      address: groupChat,
      userId: bobId,
      messageId: id,
      action: 'on_my_way',
    });
  });

  it('a press on an unknown message keeps no message id, and a stranger no person', async () => {
    const pressed = await asExtension('POST', '/api/channel-links/telegram/presses', {
      address: groupChat,
      from: '7998',
      ref: '999',
      action: 'clear',
    });
    expect(pressed.json().press).toMatchObject({ userId: null, messageId: null });
  });
});

describe('permissions', () => {
  it('an extension token without channels.link is refused', async () => {
    const token = await call(
      'POST',
      '/api/tokens',
      { session: admin },
      {
        name: 'reader',
        permissions: ['printers.view'],
      },
    );
    const reader = { token: token.json().token as string };
    const url = '/api/channel-links/telegram/messages';
    expect((await call('POST', url, reader, { address: annChat })).statusCode).toBe(403);
    expect((await call('GET', url, reader)).statusCode).toBe(403);
    expect(
      (await call('POST', '/api/channel-links/telegram/presses', reader, { address: annChat }))
        .statusCode,
    ).toBe(403);
  });

  it('the record of a period needs notifications.manage', async () => {
    const from = new Date(t.clock.now().getTime() - 100 * 3_600_000).toISOString();
    const url = `/api/channel-record?from=${from}`;
    expect((await call('GET', url, { session: ann })).statusCode).toBe(403);
    const answer = await call('GET', url, { session: admin });
    expect(answer.statusCode).toBe(200);
    expect(answer.json().messages.length).toBeGreaterThan(0);
    expect(answer.json().presses.length).toBeGreaterThan(0);
  });
});
