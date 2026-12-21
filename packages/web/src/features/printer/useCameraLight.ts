import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { createContext, type RefObject, useContext, useEffect, useRef, useState } from 'react';
import { type Api, type Me, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { can, useMe } from '../../app/session.ts';
import { useKioskSettings } from '../kiosk/kioskSettings.ts';
import { lightReasonText, lightsOfCamera, lightsQuery } from './lights.ts';
import { useInView } from './useInView.ts';

/** How often a lease is renewed; the server ends one that went 45 seconds without (spec 4). */
export const RENEW_EVERY_MS = 15_000;

/** What the person's own events on the window count as use of the device. */
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'touchstart', 'keydown', 'scroll'] as const;

/**
 * `unavailable`: no light for this camera. `manual`: a light of the
 * camera is set by hand. `not_responding`: a light does not answer. `idle`: the client let go after
 * the idle limit. Otherwise whether the light is on or off.
 */
export type CameraLightState = 'off' | 'on' | 'idle' | 'manual' | 'not_responding' | 'unavailable';

export interface CameraLight {
  state: CameraLightState;
  /** The line to show by the camera for this state, in the app language; null when nothing needs saying. */
  note: string | null;
  /**
   * The line under the note that says why, in the app language; null when there is nothing to add.
   * Set only in `not_responding`.
   */
  reason: string | null;
}

/** What is known of the person looking: when they last used the device, and their idle limit. */
export interface PersonWatch {
  /** In milliseconds since the epoch. */
  lastActivity: number;
  /** As the last lease came with it; null is never, or not known yet. */
  idleLimitS: number | null;
}

/**
 * Shared by the cameras of a screen that changes them by itself: a camera that a slideshow opens
 * did not see the person's last move, so it would count from its own start and never go idle.
 * Without it each camera watches for itself.
 */
export const PersonWatchContext = createContext<RefObject<PersonWatch> | null>(null);

/**
 * True while something covers every camera of the screen, such as a kiosk's screen saver: nobody
 * sees them, so none holds a lease.
 */
export const CamerasCoveredContext = createContext(false);

/**
 * Whether the signed-in user may hold a lease: a person with `lights.use`, or a kiosk screen that
 * sees the printers and is set to light its cameras (spec 4.16.2). A kiosk holds no `lights.use`;
 * leasing is all it gets of it. Until its settings are known a kiosk lights nothing.
 */
function mayLease(me: Me | null | undefined, kiosk: { lightCamera: boolean } | null): boolean {
  if (me == null) return false;
  if (me.kiosk != null) return can(me, 'printers.view') && kiosk?.lightCamera === true;
  return can(me, 'lights.use');
}

/** Starts a watch for a screen to give its cameras through `PersonWatchContext`. */
export function usePersonWatch(): RefObject<PersonWatch> {
  const clock = useClock();
  const watch = useRef<PersonWatch>({ lastActivity: clock.now().getTime(), idleLimitS: null });
  useEffect(() => {
    const onActivity = () => {
      watch.current.lastActivity = clock.now().getTime();
    };
    for (const type of ACTIVITY_EVENTS) {
      window.addEventListener(type, onActivity, { passive: true, capture: true });
    }
    return () => {
      for (const type of ACTIVITY_EVENTS) {
        window.removeEventListener(type, onActivity, { capture: true });
      }
    };
  }, [clock]);
  return watch;
}

function wentIdle({ lastActivity, idleLimitS }: PersonWatch, now: number): boolean {
  return idleLimitS !== null && now - lastActivity >= idleLimitS * 1000;
}

/** One lease held for one stretch of time; ended by `release`. */
interface Session {
  stopped: boolean;
  /** The lease the server gave, while one is held. */
  leaseId: string | null;
  /** The answer to the opening request, so a lease still being opened is closed when it arrives. */
  opening: Promise<void> | null;
}

/** Asks the server to forget a lease. A page that is going away has no time to wait for the answer. */
async function giveBack(api: Api, id: string): Promise<void> {
  try {
    await api.DELETE('/api/camera-leases/{id}', {
      params: { path: { id } },
      keepalive: true,
    });
  } catch {
    // The server ends a lease nobody renews after 45 seconds anyway.
  }
}

/**
 * Whether the person is looking at the camera's box: it is in the viewport and the tab is shown. An
 * environment without `IntersectionObserver` counts the box as in view, and so does a camera without
 * a box.
 */
function useLooking(ref: RefObject<Element | null> | null): boolean {
  const inView = useInView(ref);
  const [shown, setShown] = useState(() => document.visibilityState === 'visible');
  const [away, setAway] = useState(false);

  useEffect(() => {
    const onVisibility = () => setShown(document.visibilityState === 'visible');
    const onHide = () => setAway(true);
    const onShow = () => setAway(false);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
    };
  }, []);

  return inView && shown && !away;
}

/**
 * Holds a lease on the light of a camera while the person looks at it (camera light spec, section
 * 4): the camera's box is in the viewport, the tab is shown, nothing covers the cameras and the
 * person may use lights, or the screen is a kiosk set to light its cameras. A kiosk's lease comes without an idle limit, so
 * it lasts while the kiosk shows the camera. Every
 * place that shows a camera goes through this hook, so the rule is written once. A `ref` of null is
 * a camera without a box, such as a neighbour on the walk-through: it counts as in view, and every
 * other rule stays.
 *
 * The lease is renewed every 15 seconds with the seconds since the last pointer, touch, key or
 * scroll event. At the idle limit the lease says the person has gone, the hook gives it back itself
 * and reports `idle`; the next event opens a new one. The lease is given back on unmount, on
 * `pagehide`, when the tab is hidden and when the box leaves the viewport. A `lazy` camera, one of
 * many on a page, loads its printer's lights only once someone looks at it.
 */
export function useCameraLight(
  printerId: string,
  camera: string,
  ref: RefObject<Element | null> | null,
  { lazy = false }: { lazy?: boolean } = {},
): CameraLight {
  const { t, i18n } = useLingui();
  const api = useApi();
  const clock = useClock();
  const me = useMe().data;
  const looking = useLooking(ref);
  // A page of many cameras asks for the lights of those someone looks at, not all of them at once.
  const lights = useQuery({ ...lightsQuery(api, printerId), enabled: !lazy || looking }).data;
  const mayUse = mayLease(me, useKioskSettings());
  const covered = useContext(CamerasCoveredContext);
  const own = lights === undefined ? [] : lightsOfCamera(lights, camera);
  const shared = useContext(PersonWatchContext);
  const ownWatch = useRef<PersonWatch>({ lastActivity: clock.now().getTime(), idleLimitS: null });
  const watch = shared ?? ownWatch;
  const [idle, setIdle] = useState(() => wentIdle(watch.current, clock.now().getTime()));
  const idleNow = useRef(false);
  idleNow.current = idle;
  /** The end of the previous session, so a new lease is opened only after the old one is gone. */
  const previous = useRef<Promise<void>>(Promise.resolve());

  // Activity is tracked whenever the hook lives, so the first movement after idle is noticed.
  useEffect(() => {
    const onActivity = () => {
      watch.current.lastActivity = clock.now().getTime();
      if (idleNow.current) setIdle(false);
    };
    for (const type of ACTIVITY_EVENTS) {
      window.addEventListener(type, onActivity, { passive: true, capture: true });
    }
    return () => {
      for (const type of ACTIVITY_EVENTS) {
        window.removeEventListener(type, onActivity, { capture: true });
      }
    };
  }, [clock, watch]);

  // The notes are for everyone who sees the printer; only holding a lease needs lights.use, or a
  // kiosk screen.
  const hasLight = own.length > 0;
  const holding = mayUse && hasLight && looking && !covered && !idle;

  useEffect(() => {
    if (!holding) return;
    const session: Session = { stopped: false, leaseId: null, opening: null };
    /** The idle limit the lease came with; null is never. */
    let idleLimitS: number | null = null;

    const open = (): Promise<void> => {
      const opening = (async () => {
        await previous.current;
        if (session.stopped) return;
        try {
          const { data } = await api.POST('/api/camera-leases', {
            body: { printerId, camera },
          });
          if (data === undefined) return;
          if (session.stopped) {
            await giveBack(api, data.id);
            return;
          }
          session.leaseId = data.id;
          idleLimitS = data.idleLimitS;
          watch.current.idleLimitS = data.idleLimitS;
        } catch {
          // Tried again at the next beat.
        }
      })();
      session.opening = opening;
      void opening.finally(() => {
        if (session.opening === opening) session.opening = null;
      });
      return opening;
    };

    const idleSeconds = () =>
      Math.max(0, Math.floor((clock.now().getTime() - watch.current.lastActivity) / 1000));

    const beat = async () => {
      if (session.stopped || session.opening !== null) return;
      const id = session.leaseId;
      if (id === null) {
        await open();
        return;
      }
      const idleS = idleSeconds();
      if (idleLimitS !== null && idleS >= idleLimitS) {
        setIdle(true);
        return;
      }
      try {
        const { data, response } = await api.PUT('/api/camera-leases/{id}', {
          params: { path: { id } },
          body: { idleS },
        });
        if (session.stopped || session.leaseId !== id) return;
        if (response.status === 404) {
          session.leaseId = null;
          await open();
        } else if (data !== undefined && !data.alive) {
          session.leaseId = null;
          setIdle(true);
        }
      } catch {
        // The lease lives for 45 seconds without a renewal; the next beat tries again.
      }
    };

    void open();
    const timer = setInterval(() => void beat(), RENEW_EVERY_MS);

    const release = () => {
      if (session.stopped) return;
      session.stopped = true;
      clearInterval(timer);
      const id = session.leaseId;
      session.leaseId = null;
      const done = id === null ? (session.opening ?? Promise.resolve()) : giveBack(api, id);
      previous.current = done.then(
        () => undefined,
        () => undefined,
      );
    };

    window.addEventListener('pagehide', release);
    return () => {
      window.removeEventListener('pagehide', release);
      release();
    };
  }, [holding, api, clock, printerId, camera, watch]);

  if (!hasLight) return { state: 'unavailable', note: null, reason: null };
  const manual = own.filter((light) => light.mode !== 'auto');
  if (manual.length > 0) {
    const on = manual.some((light) => light.mode === 'on');
    return {
      state: 'manual',
      note: on ? t`Light switched on by hand` : t`Light switched off by hand`,
      reason: null,
    };
  }
  const failing = own.find((light) => light.health !== 'ok');
  if (failing !== undefined) {
    return {
      state: 'not_responding',
      note: t`Light not responding`,
      reason: lightReasonText(failing.reason, i18n),
    };
  }
  if (idle && mayUse) {
    return { state: 'idle', note: t`The light turned off because of inactivity`, reason: null };
  }
  return { state: own.some((light) => light.on === true) ? 'on' : 'off', note: null, reason: null };
}
