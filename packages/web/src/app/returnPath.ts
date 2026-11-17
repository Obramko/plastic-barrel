/**
 * The page a person opened before they had to sign in through another site, such as Google, which
 * brings them back to `/`. It lives in this tab's session storage only.
 */
const KEY = 'pb-return-path';

/** Remembers the page to open once signed in; `/` needs no remembering. */
export function rememberReturnPath(path: string): void {
  if (path === '/' || path === '') return;
  try {
    sessionStorage.setItem(KEY, path);
  } catch {
    // Storage is off; the person starts on the farm page instead.
  }
}

/** The remembered page, forgotten as it is read; null when none or not a path on this site. */
export function takeReturnPath(): string | null {
  try {
    const path = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return path?.startsWith('/') && !path.startsWith('//') ? path : null;
  } catch {
    return null;
  }
}
