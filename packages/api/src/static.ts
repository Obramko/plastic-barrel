import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/** Vite puts hashed bundles here; their names change with their content. */
const HASHED_PREFIX = '/assets/';

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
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

/**
 * Serves the built web app from `dist` (spec 7.4). `@fastify/static` only provides `reply.sendFile`;
 * the one route is declared here so it carries `config.permission` like every other route. Files in
 * the build are served as they are, hashed bundles cached for good. Any other `GET` outside `/api`
 * that does not look like a file gets `index.html`, so the app's own router handles the path. API
 * paths fall through to the normal JSON 404.
 */
export async function registerWebApp(app: FastifyInstance, dist: string): Promise<void> {
  const root = resolve(dist);
  await app.register(fastifyStatic, { root, serve: false });

  app.get(
    '/*',
    { config: { permission: null }, schema: { hide: true } },
    async (request, reply) => {
      const pathname = request.url.split('?', 1)[0] ?? '/';
      if (isApiPath(pathname)) return reply.callNotFound();

      const file = await fileUnder(root, pathname);
      if (file !== null) {
        return file.startsWith(HASHED_PREFIX)
          ? reply.sendFile(file, { maxAge: '365d', immutable: true })
          : reply.sendFile(file, { maxAge: 0 });
      }
      if (extname(pathname) !== '') return reply.callNotFound();
      return reply
        .header('cache-control', 'no-cache')
        .sendFile('index.html', { cacheControl: false });
    },
  );
}
