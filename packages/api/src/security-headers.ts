import type { FastifyInstance } from 'fastify';
import { isApiPath } from './api-path.ts';
import { isDocsPath } from './docs-site.ts';

/** API answers are data: nothing in them may load, run or be framed. */
const API_POLICY = "default-src 'none'; frame-ancestors 'none'";

/**
 * The style elements React Aria puts into the page: a touch-action rule for pressable elements
 * (`usePress`) and, on iOS while a dialog is open, an overscroll rule (`usePreventScroll`). A test
 * checks these hashes against every style element of the installed version.
 */
const REACT_ARIA_STYLES = [
  "'sha256-38RhXrc7EdReTKsOm23ZPOCUgniTUUcjky8QOOrQx6o='",
  "'sha256-gYiS/BvZvRcK27JIXTuwhZ3hs2+VJ1X+2gUlE+farlg='",
].join(' ');

/** A host name or address with an optional port, and nothing a policy could misread. */
const PLAIN_HOST = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;

/**
 * The policy for the web app (spec 7.4): everything from this origin. The event stream is named for
 * the request host too, since older browsers do not count `ws:` as `'self'`; a host that is not a
 * plain name is left out rather than copied into the header. Images may come from anywhere over
 * http or https, since printer cameras are shown straight from where the printer says they are
 * (spec 4.9.1). `data:` images are allowed for the tab icon, which is drawn with its badge into a
 * data URL (favicon badge design), and `blob:` images for a camera stream read through the server,
 * whose frames the page shows one by one from blob URLs.
 */
function appPolicy(host: string | undefined): string {
  const socket = host !== undefined && PLAIN_HOST.test(host) ? ` ws://${host} wss://${host}` : '';
  return [
    "default-src 'self'",
    // The page that fills a bed compiles its layout module; the word allows no other code.
    "script-src 'self' 'wasm-unsafe-eval'",
    `style-src 'self' ${REACT_ARIA_STYLES}`,
    "font-src 'self'",
    "img-src 'self' data: blob: http: https:",
    "manifest-src 'self'",
    "worker-src 'self'",
    `connect-src 'self'${socket}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * The policy for the docs site: its own files, its own inline scripts by their hashes, and inline
 * styles, which the generator writes into pages for code colours. Nothing from other sites.
 */
function docsPolicy(scripts: readonly string[]): string {
  return [
    "default-src 'self'",
    ['script-src', "'self'", ...scripts].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * Security headers on every answer, errors and 404s included: no MIME sniffing, no referrer to other
 * sites, no framing, and a Content-Security-Policy that is strict for the API and allows the web
 * app only its own origin. `docsScripts` are the hashes of the docs site's inline scripts.
 */
export function registerSecurityHeaders(
  app: FastifyInstance,
  { docsScripts = [] }: { docsScripts?: readonly string[] } = {},
): void {
  const docs = docsPolicy(docsScripts);
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    reply.header('x-frame-options', 'DENY');
    reply.header(
      'content-security-policy',
      isApiPath(request.url)
        ? API_POLICY
        : isDocsPath(request.url)
          ? docs
          : appPolicy(request.headers.host),
    );
    return payload;
  });
}
