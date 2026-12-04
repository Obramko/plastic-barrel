import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/** Where the user documentation is served: the site built from `docs/user` (packages/docs-site). */
export const DOCS_PREFIX = '/docs';

/** Whether a request URL (path and query) names a page or a file of the docs site. */
export function isDocsPath(url: string): boolean {
  const pathname = url.split('?', 1)[0] ?? '';
  return pathname === DOCS_PREFIX || pathname.startsWith(`${DOCS_PREFIX}/`);
}

/**
 * The CSP hashes of the inline scripts on the site's pages. The generator writes the same few into
 * every page, such as the one that picks the light or dark look before the page shows, so the home
 * page has them all.
 */
export function docsInlineScriptHashes(dist: string): string[] {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const hashes = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    (match) =>
      `'sha256-${createHash('sha256')
        .update(match[1] ?? '')
        .digest('base64')}'`,
  );
  return [...new Set(hashes)];
}

/** The file under `root` that `pathname` names, or null when it escapes the root or is not a file. */
async function fileUnder(root: string, pathname: string): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const file = resolve(root, `.${decoded}`);
  if (!file.startsWith(root + sep)) return null;
  try {
    return (await stat(file)).isFile() ? file.slice(root.length) : null;
  } catch {
    return null;
  }
}

/** The file a path of the site names: a page is served without `.html`, a folder by its index. */
async function pageFile(root: string, pathname: string): Promise<string | null> {
  const candidates = pathname.endsWith('/')
    ? [`${pathname}index.html`]
    : [pathname, `${pathname}.html`, `${pathname}/index.html`];
  for (const candidate of candidates) {
    const file = await fileUnder(root, candidate);
    if (file !== null) return file;
  }
  return null;
}

/**
 * Serves the docs site at `/docs/` to anyone, signed in or not: the same pages as on GitHub Pages,
 * available on a farm without a way out to the internet. Hashed assets are cached for good, pages
 * never; a path that names nothing gets the site's own 404 page.
 */
export async function registerDocsSite(app: FastifyInstance, dist: string): Promise<void> {
  const root = resolve(dist);
  // The web app registers the plugin first when it is built; the plugin decorates the reply once.
  if (!app.hasReplyDecorator('sendFile')) {
    await app.register(fastifyStatic, { root, serve: false });
  }

  app.get(
    DOCS_PREFIX,
    { config: { permission: null }, schema: { hide: true } },
    (_request, reply) => reply.redirect(`${DOCS_PREFIX}/`, 301),
  );

  app.get(
    `${DOCS_PREFIX}/*`,
    { config: { permission: null }, schema: { hide: true } },
    async (request, reply) => {
      const pathname = (request.url.split('?', 1)[0] ?? '').slice(DOCS_PREFIX.length);
      const file = await pageFile(root, pathname);
      if (file === null) {
        return reply
          .code(404)
          .header('cache-control', 'no-cache')
          .sendFile('404.html', root, { cacheControl: false });
      }
      if (file.startsWith('/assets/')) {
        return reply.sendFile(file, root, { maxAge: '365d', immutable: true });
      }
      if (file.endsWith('.html')) {
        return reply
          .header('cache-control', 'no-cache')
          .sendFile(file, root, { cacheControl: false });
      }
      return reply.sendFile(file, root, { maxAge: 0 });
    },
  );
}
