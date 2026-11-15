import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

const call = (cookie: string, method: 'GET' | 'PUT', url: string, payload?: object) =>
  t.app.inject({ method, url, cookies: { pb_session: cookie }, ...(payload ? { payload } : {}) });

describe('GET /api/system/health', () => {
  it('needs system.view', async () => {
    expect((await call(operator, 'GET', '/api/system/health')).statusCode).toBe(403);
  });

  it('answers the server, storage, printers and queues', async () => {
    const response = await call(admin, 'GET', '/api/system/health');
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.server).toMatchObject({ version: '0.0.0', node: process.version });
    expect(body.storage.database.bytes).toBeGreaterThan(0);
    expect(body.storage.database.tables.length).toBeGreaterThan(0);
    expect(body.printers).toEqual([]);
    expect(body.queues).toMatchObject({
      scheduler: { mode: expect.any(String), waiting: expect.any(Number) },
      dispatchJobs: { running: 0 },
      notifications: { open: expect.any(Number), raisedLastHour: expect.any(Number) },
      eventStreams: { clients: 0, tokens: 0 },
      uploadSessions: { open: 0, receiving: 0, bytes: 0 },
    });
  });
});

describe('debug logs', () => {
  it('need logs.manage', async () => {
    expect((await call(operator, 'GET', '/api/system/logs')).statusCode).toBe(403);
    expect((await call(operator, 'PUT', '/api/system/logs', { categories: [] })).statusCode).toBe(
      403,
    );
    expect((await call(operator, 'GET', '/api/system/logs/export')).statusCode).toBe(403);
  });

  it('start with every category off, switch at once and keep the choice', async () => {
    const first = await call(admin, 'GET', '/api/system/logs');
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      categories: [],
      available: [
        'printer-link',
        'printer-state',
        'scheduler',
        'notifications',
        'uploads',
        'lights',
        'requests',
      ],
      limits: { entries: 20_000, bytes: 16 * 1024 * 1024 },
    });
    const saved = await call(admin, 'PUT', '/api/system/logs', {
      categories: ['scheduler', 'printer-state'],
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().categories).toEqual(['printer-state', 'scheduler']);
    expect(t.logBook.on('scheduler')).toBe(true);
    expect(await t.system.debugCategories()).toEqual(['printer-state', 'scheduler']);
    const unknown = await call(admin, 'PUT', '/api/system/logs', { categories: ['purring'] });
    expect(unknown.statusCode).toBe(400);
    await call(admin, 'PUT', '/api/system/logs', { categories: [] });
  });

  it('exports the log as JSON Lines with a header, names hidden by default', async () => {
    await call(admin, 'PUT', '/api/system/logs', { categories: ['uploads'] });
    t.logBook.write('uploads', 'Upload session opened', {
      owner: 'whiskers',
      token: 'pb_secret123',
    });
    const response = await call(admin, 'GET', '/api/system/logs/export');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^application\/x-ndjson/);
    expect(response.headers['content-disposition']).toMatch(
      /^attachment; filename="plastic-barrel-log-2026-10-26T03-00-00Z\.jsonl"$/,
    );
    const lines = response.body
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(lines[0]).toMatchObject({
      type: 'header',
      version: '0.0.0',
      people: 'hidden',
      categories: ['uploads'],
      farmTimeZone: expect.any(String),
      serverTimeZone: expect.any(String),
      settings: expect.objectContaining({ timeZone: expect.any(String) }),
    });
    const entry = lines.find((line) => line.msg === 'Upload session opened');
    expect(entry.token).toBe('[redacted]');
    expect(entry.owner).toMatch(/^user [0-9a-f]{8}$/);
    const shown = await call(admin, 'GET', '/api/system/logs/export?people=shown');
    expect(shown.body).toContain('"owner":"whiskers"');
    expect(shown.body).not.toContain('pb_secret123');
    await call(admin, 'PUT', '/api/system/logs', { categories: [] });
  });
});
