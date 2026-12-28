import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let dist: string;

beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), 'pb-web-'));
  await mkdir(join(dist, 'assets'));
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>plastic-barrel</title>');
  await writeFile(join(dist, 'assets', 'app-mittens.js'), 'console.log("meow")');
  t = await createTestApp({ webDist: dist });
});

afterAll(async () => {
  await t?.close();
  await rm(dist, { recursive: true, force: true });
});

const get = (url: string, headers: Record<string, string> = {}) =>
  t.app.inject({ method: 'GET', url, headers: { host: 'farm.cats:18080', ...headers } });

/** The directives of a Content-Security-Policy header, by name. */
function directives(header: unknown): Record<string, string[]> {
  return Object.fromEntries(
    String(header)
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((words) => words[0] !== '')
      .map(([name = '', ...values]) => [name, values]),
  );
}

describe('security headers', () => {
  it('go on every answer: API, app, asset and 404', async () => {
    for (const url of ['/api/health', '/', '/printers/x', '/assets/app-mittens.js', '/api/nope']) {
      const response = await get(url);
      expect(response.headers['x-content-type-options'], url).toBe('nosniff');
      expect(response.headers['referrer-policy'], url).toBe('same-origin');
      expect(response.headers['x-frame-options'], url).toBe('DENY');
      expect(
        directives(response.headers['content-security-policy'])['frame-ancestors'],
        url,
      ).toEqual(["'none'"]);
    }
  });

  it('let API answers load nothing at all', async () => {
    for (const url of ['/api/health', '/%61pi/health', '/%61pi/nope', '/api%2Fnope']) {
      const policy = directives((await get(url)).headers['content-security-policy']);
      expect(policy['default-src'], url).toEqual(["'none'"]);
    }
  });

  it('let the app load only from its own origin, with the event stream on this host', async () => {
    const policy = directives((await get('/')).headers['content-security-policy']);
    expect(policy['default-src']).toEqual(["'self'"]);
    for (const name of ['font-src', 'manifest-src', 'worker-src']) {
      expect(policy[name], name).toEqual(["'self'"]);
    }
    // The page that fills a bed compiles its layout module; that allows no other code.
    expect(policy['script-src']).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    // Printer cameras are shown straight from wherever the printer says they are (spec 4.9.1), and
    // the tab icon with its badge is drawn into a data URL (favicon badge design), and a camera
    // stream read through the server shows each frame from a blob URL.
    expect(policy['img-src']).toEqual(["'self'", 'data:', 'blob:', 'http:', 'https:']);
    expect(policy['connect-src']).toEqual([
      "'self'",
      'ws://farm.cats:18080',
      'wss://farm.cats:18080',
    ]);
    expect(policy['object-src']).toEqual(["'none'"]);
    expect(policy['base-uri']).toEqual(["'self'"]);
    expect(policy['form-action']).toEqual(["'self'"]);
  });

  it('allows styles from the origin and every style element React Aria adds', async () => {
    // React Aria puts <style> elements into the page: a touch-action rule for pressable elements,
    // and an overscroll rule while a dialog holds the scroll on iOS. Every one of them must be
    // hashed in the policy, or the browser drops it. The app bundles the ES module build (.mjs).
    const web = createRequire(new URL('../../web/package.json', import.meta.url));
    const components = createRequire(web.resolve('react-aria-components'));
    const dist = join(dirname(components.resolve('react-aria/package.json')), 'dist');
    const modules = (await readdir(dist, { recursive: true })).filter((entry) =>
      entry.endsWith('.mjs'),
    );
    const sources = await Promise.all(
      modules.map(async (entry) => [entry, await readFile(join(dist, entry), 'utf8')] as const),
    );
    const hashes = new Set<string>();
    for (const [entry, source] of sources) {
      const sites = source.split(/createElement\(['"]style['"]\)/).length - 1;
      if (sites === 0) continue;
      const texts = [...source.matchAll(/\.textContent = `([\s\S]*?)`(\.trim\(\))?/g)];
      expect(texts.length, `${entry}: one textContent per style element`).toBe(sites);
      for (const [, template = '', trim] of texts) {
        // Interpolated names are module constants; put their values in.
        let text = template.replace(/\$\{([^}]*)\}/g, (_whole, expression: string) => {
          const name = /[\w$]+$/.exec(expression.trim())?.[0] ?? '';
          const value = new RegExp(`${name.replace(/\$/g, '\\$')} = '([^']*)'`).exec(source)?.[1];
          expect(value, `${entry}: the value of ${expression}`).toBeDefined();
          return value ?? '';
        });
        if (trim !== undefined) text = text.trim();
        hashes.add(`'sha256-${createHash('sha256').update(text).digest('base64')}'`);
      }
    }
    expect(hashes.size).toBeGreaterThanOrEqual(2);

    const policy = directives((await get('/')).headers['content-security-policy']);
    expect(policy['style-src']?.[0]).toBe("'self'");
    expect(new Set(policy['style-src']?.slice(1))).toEqual(hashes);
  });

  it('keeps a hostile Host header out of the policy', async () => {
    const response = await get('/', { host: "evil.cats; script-src 'unsafe-inline'" });
    const policy = directives(response.headers['content-security-policy']);
    expect(policy['connect-src']).toEqual(["'self'"]);
    expect(policy['script-src']).toEqual(["'self'", "'wasm-unsafe-eval'"]);
  });
});
