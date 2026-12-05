import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let dist: string;
let docs: string;

const INDEX = '<!doctype html><title>plastic-barrel</title><div id="root"></div>';

beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), 'pb-web-'));
  await mkdir(join(dist, 'assets'));
  await writeFile(join(dist, 'index.html'), INDEX);
  await writeFile(join(dist, 'assets', 'app-mittens.js'), 'console.log("meow")');
  await writeFile(join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(join(dist, 'manifest.webmanifest'), '{"name":"plastic-barrel"}');
  await writeFile(join(dist, 'sw.js'), 'self.addEventListener("fetch", () => {});');
  docs = await mkdtemp(join(tmpdir(), 'pb-docs-'));
  await writeFile(join(docs, 'index.html'), '<!doctype html><title>Caring for the cats</title>');
  await writeFile(join(docs, '404.html'), '<!doctype html><title>No such page</title>');
  t = await createTestApp({ webDist: dist, docsDist: docs });
});

afterAll(async () => {
  await t?.close();
  await rm(dist, { recursive: true, force: true });
  await rm(docs, { recursive: true, force: true });
});

describe('web app serving', () => {
  it('serves built assets publicly, cached for good', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/assets/app-mittens.js' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/javascript/);
    expect(response.headers['cache-control']).toMatch(/immutable/);
    expect(response.body).toBe('console.log("meow")');
  });

  it('serves other files at the root', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/favicon.svg' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/svg/);
  });

  it('serves the manifest and a service worker the browser checks for updates', async () => {
    const manifest = await t.app.inject({ method: 'GET', url: '/manifest.webmanifest' });
    expect(manifest.statusCode).toBe(200);
    expect(manifest.headers['content-type']).toMatch(/^application\/manifest\+json/);
    const worker = await t.app.inject({ method: 'GET', url: '/sw.js' });
    expect(worker.statusCode).toBe(200);
    expect(worker.headers['content-type']).toMatch(/javascript/);
    expect(worker.headers['cache-control']).toMatch(/max-age=0/);
  });

  it('answers app paths with index.html, never cached', async () => {
    for (const url of [
      '/',
      '/printers/00000000-0000-4000-8000-000000000000',
      '/access?tab=roles',
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type'], url).toMatch(/text\/html/);
      expect(response.headers['cache-control'], url).toBe('no-cache');
      expect(response.body, url).toBe(INDEX);
    }
  });

  it('serves the docs site beside the app, each from its own folder', async () => {
    const site = await t.app.inject({ method: 'GET', url: '/docs/' });
    expect(site.body).toContain('Caring for the cats');
    const missing = await t.app.inject({ method: 'GET', url: '/docs/feed-the-cat' });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).toContain('No such page');
    const app = await t.app.inject({ method: 'GET', url: '/' });
    expect(app.body).toBe(INDEX);
  });

  it('keeps unknown API paths a JSON 404', async () => {
    for (const url of [
      '/api/unknown',
      '/api',
      '/api/printers/x/cat-toys',
      '/%61pi/unknown',
      '/api%2Fcat-toys',
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.headers['content-type'], url).toMatch(/application\/json/);
    }
  });

  it('answers a missing file with 404 instead of the app', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/assets/app-socks.js' });
    expect(response.statusCode).toBe(404);
  });

  it('does not serve files outside the build', async () => {
    for (const url of [
      '/../package.json',
      '/%2e%2e/package.json',
      '/assets/..%2f..%2fpackage.json',
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.body, url).not.toContain('"name"');
    }
  });

  it('leaves API routes and other methods alone', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({
      ok: true,
    });
    expect((await t.app.inject({ method: 'POST', url: '/printers' })).statusCode).toBe(404);
  });

  it('declares its routes as public', () => {
    const own = t.app.routeTable.filter((route) => !route.url.startsWith('/api'));
    expect(own.length).toBeGreaterThan(0);
    for (const route of own) expect(route.permission, route.url).toBeNull();
  });
});
