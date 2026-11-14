import type { Clock } from '../clock.ts';
import type { LightLevel, LightMode } from './light.ts';

/**
 * Who holds a lease: a person's client, an API token, or the server for its own pictures. `session`
 * tells two signed-in sessions of one person apart, so a lease belongs to the session that took it.
 */
export type LeaseHolder =
  | { kind: 'user'; userId: string; session?: string }
  | { kind: 'token'; tokenId: string }
  | { kind: 'system'; purpose: string };

/** What a client asks for when a camera comes into view (camera light spec, section 4). */
export interface LeaseRequest {
  holder: LeaseHolder;
  /** The lights of the camera being looked at. */
  lightIds: string[];
  /** Whether the holder's `lightAuto` setting is on; a lease without it switches nothing. */
  auto: boolean;
  /** Seconds without use after which the lease ends; null never ends it for idleness. */
  idleLimitS: number | null;
}

/** A lease as its holder sees it. */
export interface Lease {
  id: string;
  lightIds: string[];
  /** When the lease ends unless it is renewed first. */
  expiresAt: Date;
  /** False when the lease counts for nothing because the holder's auto light is off. */
  active: boolean;
}

/** What one light should be now, and why. */
export interface WantedLight {
  on: boolean;
  /** The level a manual mode set; null in auto, where the settings give the level. */
  level: LightLevel | null;
  /**
   * `lease`: someone looks; `grace`: the last one stopped a moment ago; `mode_on` and `mode_off`:
   * a manual mode; `idle`: auto with nobody looking.
   */
  reason: 'lease' | 'grace' | 'mode_on' | 'mode_off' | 'idle';
  /**
   * When this answer changes by time alone (a grace ends, a lease runs out unless renewed); null when
   * only a request can change it.
   */
  until: Date | null;
}

/** Leases, modes and the rule that turns them into a wanted state. It sends nothing itself. */
export interface LightEngine {
  openLease(request: LeaseRequest): Lease;
  /**
   * Keeps a lease alive. `idleS` is how long the holder's device has not been used; at or past the
   * lease's idle limit the lease ends. `update` carries the holder's settings and the camera's lights
   * as they are now, so a setting changed during a lease applies from this renewal on. A lease that
   * ended (expired, released, idle) is not alive and cannot come back.
   */
  renew(
    leaseId: string,
    idleS: number,
    update?: Partial<Pick<LeaseRequest, 'auto' | 'idleLimitS' | 'lightIds'>>,
  ): { alive: boolean; lease: Lease | null };
  release(leaseId: string): void;
  /** Who holds a live lease, so a caller can check it is theirs; null for an unknown or ended one. */
  holderOf(leaseId: string): LeaseHolder | null;
  /** Who holds live leases that switch this light, for the log of its commands. */
  holders(lightId: string): LeaseHolder[];
  /** A manual mode, and the level it shows; `auto` returns the light to its leases. */
  setMode(lightId: string, mode: LightMode, level?: LightLevel | null): void;
  mode(lightId: string): { mode: LightMode; level: LightLevel | null };
  /** The lights in a manual mode. */
  lightsWithMode(): string[];
  /**
   * Forgets lights that no longer exist: their manual modes, their off grace, and the hold of every
   * lease on them. Tells no listener, since nothing runs these lights any more.
   */
  forget(lightIds: string[]): void;
  wanted(lightId: string, tuning: { offGraceS: number }): WantedLight;
  /** Ends the leases that ran out and returns the lights they covered. */
  tick(): string[];
  /** Called with the lights whose wanted state may have changed; returns a function that stops it. */
  onChange(listener: (lightIds: string[]) => void): () => void;
}

interface HeldLease {
  holder: LeaseHolder;
  lightIds: string[];
  auto: boolean;
  idleLimitS: number | null;
  renewedAt: number;
}

/** How long a lease lives without a renewal (spec 4: 45 s). */
export const LEASE_TTL_S = 45;

export function createLightEngine(options: {
  clock: Clock;
  ttlS?: number;
  newId?: () => string;
}): LightEngine {
  const { clock } = options;
  const ttlMs = (options.ttlS ?? LEASE_TTL_S) * 1000;
  const newId = options.newId ?? (() => crypto.randomUUID());
  const leases = new Map<string, HeldLease>();
  const modes = new Map<string, { mode: LightMode; level: LightLevel | null }>();
  /** When the last active lease on a light ended, for the off grace. */
  const endedAt = new Map<string, number>();
  const listeners = new Set<(lightIds: string[]) => void>();

  const emit = (lightIds: string[]) => {
    if (lightIds.length === 0) return;
    const unique = [...new Set(lightIds)];
    for (const listener of listeners) listener(unique);
  };

  const view = (id: string, lease: HeldLease): Lease => ({
    id,
    lightIds: [...lease.lightIds],
    expiresAt: new Date(lease.renewedAt + ttlMs),
    active: lease.auto,
  });

  /** Ends a lease at `at` and returns the lights it switched. */
  const end = (id: string, at: number): string[] => {
    const lease = leases.get(id);
    if (lease === undefined) return [];
    leases.delete(id);
    if (!lease.auto) return [];
    for (const lightId of lease.lightIds) {
      if (!litByLease(lightId)) endedAt.set(lightId, at);
    }
    return lease.lightIds;
  };

  const litByLease = (lightId: string): boolean => {
    for (const lease of leases.values()) {
      if (lease.auto && lease.lightIds.includes(lightId)) return true;
    }
    return false;
  };

  /** Ends every lease that ran out; each ends when it ran out, not when it is noticed. */
  const expire = (): string[] => {
    const now = clock.now().getTime();
    const changed: string[] = [];
    for (const [id, lease] of leases) {
      if (now - lease.renewedAt >= ttlMs) changed.push(...end(id, lease.renewedAt + ttlMs));
    }
    return changed;
  };

  return {
    openLease(request) {
      expire();
      const id = newId();
      const lease: HeldLease = {
        holder: request.holder,
        lightIds: [...new Set(request.lightIds)],
        auto: request.auto,
        idleLimitS: request.idleLimitS,
        renewedAt: clock.now().getTime(),
      };
      leases.set(id, lease);
      if (lease.auto) emit(lease.lightIds);
      return view(id, lease);
    },

    renew(leaseId, idleS, update) {
      const expired = expire();
      const lease = leases.get(leaseId);
      if (lease === undefined) {
        emit(expired);
        return { alive: false, lease: null };
      }
      const changed = [...expired];
      const now = clock.now().getTime();
      if (update?.idleLimitS !== undefined) lease.idleLimitS = update.idleLimitS;
      if (lease.idleLimitS !== null && idleS >= lease.idleLimitS) {
        changed.push(...end(leaseId, now));
        emit(changed);
        return { alive: false, lease: null };
      }
      const before = lease.auto ? lease.lightIds : [];
      if (update?.auto !== undefined) lease.auto = update.auto;
      if (update?.lightIds !== undefined) lease.lightIds = [...new Set(update.lightIds)];
      const after = lease.auto ? lease.lightIds : [];
      const dropped = before.filter((lightId) => !after.includes(lightId));
      for (const lightId of dropped) {
        if (!litByLease(lightId)) endedAt.set(lightId, now);
      }
      changed.push(...dropped, ...after.filter((lightId) => !before.includes(lightId)));
      lease.renewedAt = now;
      emit(changed);
      return { alive: true, lease: view(leaseId, lease) };
    },

    release(leaseId) {
      const changed = expire();
      changed.push(...end(leaseId, clock.now().getTime()));
      emit(changed);
    },

    holderOf(leaseId) {
      emit(expire());
      return leases.get(leaseId)?.holder ?? null;
    },

    holders(lightId) {
      const now = clock.now().getTime();
      return [...leases.values()]
        .filter(
          (lease) =>
            lease.auto && lease.lightIds.includes(lightId) && now - lease.renewedAt < ttlMs,
        )
        .map((lease) => lease.holder);
    },

    setMode(lightId, mode, level = null) {
      if (mode === 'auto') modes.delete(lightId);
      else modes.set(lightId, { mode, level });
      endedAt.delete(lightId);
      emit([lightId]);
    },

    mode(lightId) {
      return modes.get(lightId) ?? { mode: 'auto', level: null };
    },

    lightsWithMode() {
      return [...modes.keys()];
    },

    forget(lightIds) {
      const gone = new Set(lightIds);
      for (const lightId of gone) {
        modes.delete(lightId);
        endedAt.delete(lightId);
      }
      for (const lease of leases.values()) {
        lease.lightIds = lease.lightIds.filter((lightId) => !gone.has(lightId));
      }
    },

    wanted(lightId, tuning) {
      // Expired leases are dropped here without telling listeners: the caller is one of them, and
      // `until` already brought it here at the moment they ran out.
      expire();
      const manual = modes.get(lightId);
      if (manual !== undefined) {
        return manual.mode === 'on'
          ? { on: true, level: manual.level, reason: 'mode_on', until: null }
          : { on: false, level: null, reason: 'mode_off', until: null };
      }
      let runsOut: number | null = null;
      for (const lease of leases.values()) {
        if (!lease.auto || !lease.lightIds.includes(lightId)) continue;
        const expiry = lease.renewedAt + ttlMs;
        runsOut = runsOut === null ? expiry : Math.max(runsOut, expiry);
      }
      if (runsOut !== null) {
        return { on: true, level: null, reason: 'lease', until: new Date(runsOut) };
      }
      const ended = endedAt.get(lightId);
      const graceEnds = ended === undefined ? null : ended + tuning.offGraceS * 1000;
      if (graceEnds !== null && clock.now().getTime() < graceEnds) {
        return { on: true, level: null, reason: 'grace', until: new Date(graceEnds) };
      }
      return { on: false, level: null, reason: 'idle', until: null };
    },

    tick() {
      const changed = [...new Set(expire())];
      emit(changed);
      return changed;
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
