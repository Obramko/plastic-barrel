/**
 * Whether a request URL (path and query) names the API, the slicer endpoints under `/slicer/`
 * included. The router decodes percent-escapes, so
 * `/%61pi/health` is an API path too; a path that does not decode counts as one, so it gets the
 * stricter answer.
 */
export function isApiPath(url: string): boolean {
  const raw = url.split('?', 1)[0] ?? '';
  let pathname: string;
  try {
    pathname = decodeURIComponent(raw);
  } catch {
    return true;
  }
  return pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/slicer/');
}
