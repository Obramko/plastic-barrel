import {
  type Clock,
  type FarmAction,
  type FreePrinterState,
  type FreePrinterView,
  freePrinters,
  type Language,
  misfitSpool,
  type NothingWhy,
} from '@plastic-barrel/core';
import type { AccountRepository, ChannelLink, ChannelRepository } from '@plastic-barrel/db';
import type { PlayerRun } from './player-runtime.ts';

/** How far back the feed reads the clears: a group older than this is not told any more. */
export const FREE_PRINTERS_WINDOW_MS = 24 * 3_600_000;

/** Why a free printer waits, as far as the scheduler says (owner's answer of 25.11). */
export type FreeReason =
  | { kind: 'manual' }
  | {
      kind: 'nothing';
      why: NothingWhy;
      /** The loaded spool, for "nothing fits its white PLA"; null when none is known. */
      spool: { material: string; colour: string | null } | null;
      /** The empty tools a plate of its queues needs (untracked filament per head design 10.3). */
      emptyTools?: number[];
    };

/** One dispatcher's message about one group of free printers. */
export interface DispatcherMessageOut {
  channel: string;
  address: string;
  language: Language;
  timeZone: string;
  key: string;
  location: { id: string; name: string };
  severalLocations: boolean;
  clearedAt: Date;
  /** Who cleared the group's plates, by username. */
  clearedBy: string[];
  /** The scheduler is off, so no printer starts by itself. */
  schedulerOff: boolean;
  printers: Array<{
    id: string;
    name: string;
    state: FreePrinterState;
    /** Why a free printer waits; null when the scheduler is off or says nothing. */
    reason: FreeReason | null;
  }>;
  done: boolean;
}

export interface DispatcherMessagesDeps {
  clock: Pick<Clock, 'now'>;
  farm: {
    views(): readonly FreePrinterView[];
    locations(): ReadonlyArray<{ id: string; name: string }>;
  };
  /** The farm's actions at a location since a moment. */
  actions: (locationId: string, since: Date) => Promise<FarmAction[]>;
  farmSettings: () => Promise<{
    freePrintersNoticeMin: number;
    visitToleranceMin: number;
    schedulerMode: string;
  }>;
  userSettings: (userId: string) => Promise<{ language: Language; timeZone: string }>;
  /** Whether a print block in force covers the printer now. */
  blocked: (printerId: string, now: Date) => boolean;
  /** The scheduler's last run; null before the first. */
  player: () => PlayerRun | null;
  channels: Pick<ChannelRepository, 'listLinks'>;
  accounts: Pick<AccountRepository, 'getUser'>;
}

/**
 * The messages about free printers each dispatcher's private chat should show now (notifications
 * design 8, plan R18 and phase 4, the owner's answer of 25 November): printers cleared and waiting
 * for a print that the scheduler will not start. With the scheduler off that is every one; with
 * it on, a printer in Manual and a printer in auto the scheduler gives nothing, with its reason.
 * A printer the scheduler starts, whose start waits for a person, or that waits to choose its
 * plate together with the rest of its visit, is not free. A group whose
 * printers no longer wait comes once more as `done`, so a chat can say so. It does not follow
 * shifts, and group chats get nothing.
 */
export async function dispatcherMessages(
  deps: DispatcherMessagesDeps,
  channel: string,
): Promise<DispatcherMessageOut[]> {
  const settings = await deps.farmSettings();
  if (settings.freePrintersNoticeMin <= 0) return [];
  const now = deps.clock.now();
  const views = deps.farm.views();
  const locations = deps.farm.locations();
  const schedulerOff = settings.schedulerMode === 'off';
  const run = schedulerOff ? null : deps.player();
  const decisions = new Map((run?.decisions ?? []).map((one) => [one.printerId, one]));
  const aboutToStart = new Set(
    [...decisions.values()]
      .filter(
        (one) =>
          (one.kind === 'start' && (one.outcome === 'started' || one.outcome === 'waiting')) ||
          // It chooses its plate with the rest of its visit, and the player starts it then.
          (one.kind === 'nothing' && one.why === 'together'),
      )
      .map((one) => one.printerId),
  );
  const since = new Date(now.getTime() - FREE_PRINTERS_WINDOW_MS);
  const actions = (
    await Promise.all(locations.map((location) => deps.actions(location.id, since)))
  ).flat();
  const groups = freePrinters(views, actions, now, {
    noticeS: settings.freePrintersNoticeMin * 60,
    toleranceS: settings.visitToleranceMin * 60,
    blocked: new Set(views.filter((view) => deps.blocked(view.id, now)).map((view) => view.id)),
    aboutToStart,
  });
  if (groups.length === 0) return [];

  const modes = new Map(views.map((view) => [view.id, view.mode]));
  const reasonOf = (printerId: string, state: FreePrinterState): FreeReason | null => {
    if (schedulerOff || state !== 'free') return null;
    if (modes.get(printerId) === 'manual') return { kind: 'manual' };
    const decision = decisions.get(printerId);
    if (decision?.kind !== 'nothing') return null;
    const printer = run?.input?.printers.find((one) => one.id === printerId);
    const { spool, emptyTools } =
      printer === undefined
        ? { spool: null, emptyTools: [] }
        : misfitSpool(printer, decision.passedOver);
    return {
      kind: 'nothing',
      why: decision.why,
      spool,
      ...(emptyTools.length === 0 ? {} : { emptyTools }),
    };
  };
  const names = new Map<string, string>();
  for (const userId of new Set(groups.flatMap((group) => group.clearedBy))) {
    names.set(userId, (await deps.accounts.getUser(userId))?.username ?? '');
  }

  const out: DispatcherMessageOut[] = [];
  for (const link of await dispatcherChats(deps, channel)) {
    const { language, timeZone } = await deps.userSettings(link.userId);
    for (const group of groups) {
      const location = locations.find((candidate) => candidate.id === group.locationId);
      out.push({
        channel: link.channel,
        address: link.address,
        language,
        timeZone,
        key: group.key,
        location: { id: group.locationId, name: location?.name ?? '' },
        severalLocations: locations.length > 1,
        clearedAt: group.clearedAt,
        clearedBy: group.clearedBy.flatMap((userId) => names.get(userId) || []),
        schedulerOff,
        printers: group.printers.map((printer) => ({
          id: printer.id,
          name: printer.name,
          state: printer.state,
          reason: reasonOf(printer.id, printer.state),
        })),
        done: group.done,
      });
    }
  }
  return out;
}

/** The private chats of the dispatchers (`prints.dispatch`) with notifications on. */
async function dispatcherChats(
  deps: Pick<DispatcherMessagesDeps, 'channels' | 'accounts'>,
  channel: string,
): Promise<ChannelLink[]> {
  const chats: ChannelLink[] = [];
  for (const link of await deps.channels.listLinks(channel)) {
    if (link.chatKind !== 'private' || !link.notify) continue;
    const user = await deps.accounts.getUser(link.userId);
    if (
      user === null ||
      !user.permissions.includes('prints.dispatch') ||
      !user.permissions.includes('printers.view')
    ) {
      continue;
    }
    chats.push(link);
  }
  return chats;
}
