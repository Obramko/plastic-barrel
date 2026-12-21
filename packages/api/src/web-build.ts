import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The id the web build in `dist` was given (`build-id.txt`, written by the web app's build), or null
 * when it has none. It names the build a reload of the app brings, which the event stream announces
 * so that open screens find they run an older one.
 */
export function readWebBuildId(dist: string): string | null {
  try {
    return readFileSync(join(dist, 'build-id.txt'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}
