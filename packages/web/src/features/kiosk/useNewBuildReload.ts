import { useEffect, useRef } from 'react';
import { reloadForBuild, useNewBuild } from '../../app/build.ts';

/** How long nobody touches a touch screen before it reloads for a new build. */
export const KIOSK_RELOAD_IDLE_MS = 30_000;

/** Whether a dialog is open, such as a confirmation a person is in the middle of. */
function dialogOpen(): boolean {
  return document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
}

/**
 * Reloads a kiosk screen once the server serves a newer build than it runs (kiosk design, spec
 * 4.16): a display board at once, as nobody uses it; a touch screen once nobody has touched it for
 * `KIOSK_RELOAD_IDLE_MS` and no dialog is open. A dialog still open then puts it off as long again.
 * `beforeReload` runs just before, so the screen can keep what it shows across the reload.
 */
export function useNewBuildReload(kind: 'touch' | 'board', beforeReload: () => void): void {
  const newBuild = useNewBuild();
  const before = useRef(beforeReload);
  before.current = beforeReload;
  useEffect(() => {
    if (newBuild === null) return;
    const reload = () => {
      before.current();
      reloadForBuild(newBuild);
    };
    if (kind === 'board') {
      reload();
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => (dialogOpen() ? wait() : reload()), KIOSK_RELOAD_IDLE_MS);
    };
    wait();
    const events = ['pointerdown', 'keydown'] as const;
    for (const name of events) window.addEventListener(name, wait, { capture: true });
    return () => {
      clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, wait, { capture: true });
    };
  }, [kind, newBuild]);
}

const SLEEPING_KEY = 'pb.kiosk.sleeping';

/** Remembers for the next page whether the screen saver is up, so a reload does not wake the screen. */
export function keepSleepingAcrossReload(sleeping: boolean): void {
  try {
    if (sleeping) sessionStorage.setItem(SLEEPING_KEY, '1');
    else sessionStorage.removeItem(SLEEPING_KEY);
  } catch {
    // Without storage the screen wakes after the reload, and the screen saver comes back later.
  }
}

/** Whether the screen saver was up before a reload; asked once, when the screen starts. */
export function takeSleepingAfterReload(): boolean {
  try {
    const sleeping = sessionStorage.getItem(SLEEPING_KEY) === '1';
    sessionStorage.removeItem(SLEEPING_KEY);
    return sleeping;
  } catch {
    return false;
  }
}
