import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let docs: string;

const THEME_SCRIPT = 'document.documentElement.classList.add("dark")';
const HOME = `<!doctype html><title>Caring for the cats</title><script>${THEME_SCRIPT}</script>`;
const PAGE = '<!doctype html><title>Clear a plate</title>';
const UK_HOME = '<!doctype html><title>Як доглядати котів</title>';
const NOT_FOUND = '<!doctype html><title>No such page</title>';

beforeAll(async () => {
  docs = await mkdtemp(join(tmpdir(), 'pb-docs-'));
  await mkdir(join(docs, 'assets'));
  await mkdir(join(docs, 'en', 'daily-work'), { recursive: true });
  await mkdir(join(docs, 'uk'));
  await writeFile(join(docs, 'index.html'), HOME);
  await writeFile(join(docs, '404.html'), NOT_FOUND);
  await writeFile(join(docs, 'en', 'daily-work', 'clear-plates.html'), PAGE);
  await writeFile(join(docs, 'uk', 'index.html'), UK_HOME);
  await writeFile(join(docs, 'assets', 'app.Whiskers1.js'), 'console.log("purr")');
  // No web app: the docs do not depend on it.
  t = await createTestApp({ docsDist: docs });
});

afterAll(async () => {
  await t?.close();
  await rm(docs, { recursive: true, force: true });
});

describe('the docs site at /docs', () => {
  it('sends /docs to the home page of the site', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/docs?from=menu' });
    expect(response.statusCode).toBe(301);
    expect(response.headers.location).toBe('/docs/');
  });

  it('serves the home page of each language to anyone, never cached', async () => {
    for (const [url, body] of [
      ['/docs/', HOME],
      ['/docs/uk/', UK_HOME],
      ['/docs/uk', UK_HOME],
    ] as const) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type'], url).toMatch(/text\/html/);
      expect(response.headers['cache-control'], url).toBe('no-cache');
      expect(response.body, url).toBe(body);
    }
  });

  it('serves a page by its address without .html, and with it', async () => {
    for (const url of [
      '/docs/en/daily-work/clear-plates',
      '/docs/en/daily-work/clear-plates.html',
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(response.body, url).toBe(PAGE);
    }
  });

  it('caches hashed assets for good', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/docs/assets/app.Whiskers1.js' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toMatch(/immutable/);
    expect(response.body).toBe('console.log("purr")');
  });

  it("answers a missing page with the site's own 404 page", async () => {
    for (const url of ['/docs/en/daily-work/feed-the-cat', '/docs/assets/missing.js']) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.headers['content-type'], url).toMatch(/text\/html/);
      expect(response.body, url).toBe(NOT_FOUND);
    }
  });

  it('serves nothing outside the site', async () => {
    for (const url of ['/docs/%2e%2e/%2e%2e/package.json', '/docs/..%2f..%2fpackage.json']) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.body, url).not.toContain('plastic-barrel');
    }
  });

  it("lets the site run its own inline scripts and nothing else's", async () => {
    const response = await t.app.inject({ method: 'GET', url: '/docs/' });
    const policy = String(response.headers['content-security-policy']);
    const hash = createHash('sha256').update(THEME_SCRIPT).digest('base64');
    expect(policy).toContain(`script-src 'self' 'sha256-${hash}'`);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });

  it("keeps the app's policy on the app's pages", async () => {
    const response = await t.app.inject({ method: 'GET', url: '/api/health' });
    expect(String(response.headers['content-security-policy'])).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  });
});
