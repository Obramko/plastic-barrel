import {
  type Clock,
  effectiveSettings,
  loadedSlots,
  QueueRuleError,
  type RunSlot,
  rowNeedsPlate,
  type Spool,
  type StartDecision,
  spoolDetailText,
  spoolLabelParts,
  startHurdles,
  toolsOfSlots,
  type UntrackedFilament,
  viewForSlots,
} from '@plastic-barrel/core';
import type {
  ColourRepository,
  EffectRepository,
  OrderRepository,
  QueueRepository,
} from '@plastic-barrel/db';
import { colourNamesOf, spoolColourName } from './colour-names.ts';
import { filamentNames, type LinkSuggestionDeps, linkSuggestions } from './link-suggestions.ts';
import { untrackedSpool } from './player-input.ts';
import type { ConfirmDetails, ConfirmSpool } from './player-runtime.ts';
import { screenPreparationHeat, waitHeat } from './preparation-heat.ts';
import type { PrintBlocks } from './print-blocks.ts';
import { stateOf } from './scheduler-input.ts';
import type { SettingsService } from './settings.ts';
import { headStarts, type StartCheckDeps, severalTools, startChecks } from './start-checks.ts';

/** Why the server refused a scheduler's start (spec 11.3); also a start's own refusal codes. */
export type CheckRefusal =
  | 'printer_gone'
  | 'not_auto'
  | 'not_ready'
  | 'start_in_progress'
  | 'row_gone'
  | 'row_mismatch'
  | 'row_closed'
  | 'row_done'
  | 'version_gone'
  | 'print_blocked'
  | string;

export interface PlayerCheckDeps extends StartCheckDeps {
  queues: Pick<QueueRepository, 'row'>;
  orders: Pick<OrderRepository, 'get'>;
  blocks: Pick<PrintBlocks, 'schedule' | 'featureOn'>;
  clock: Clock;
  /** Whether a start or another holder has the printer's lock now. */
  holds(printerId: string): boolean;
  /** The bed targets the farm holds on a printer, for the heat of a wait (spec 7.3a). */
  bedTargets?: (printerId: string) => ReadonlyMap<string, number> | null;
}

/**
 * A passed check carries the spools each slot records and, when the printer heats for its own
 * preparation of a print (`screenPreparationHeat`), `overPreparationHeat` for the start to go on
 * over that heat.
 */
export type CheckResult =
  | { ok: true; slots: RunSlot[]; overPreparationHeat?: boolean }
  | { ok: false; reason: CheckRefusal };

/**
 * The server's check of a start a scheduler decided (scheduler rethink spec 11.3), read again from
 * the farm as it is now: the printer is in auto, ready and free, the row still needs a plate and
 * prints this one, its order is active, the version may start on the printer (the start checks of a
 * start by hand), and no print block covers the start. Heat of the printer's own preparation for a
 * print leaves it ready (`screenPreparationHeat`). A decision that fails it is logged and
 * dropped; one that passes comes with the spools each slot records.
 */
export function playerCheck(deps: PlayerCheckDeps) {
  const { versionRefusals, toolSlots } = startChecks(deps);

  return async function check(decision: StartDecision): Promise<CheckResult> {
    const now = deps.clock.now();
    const view = deps.farm.view(decision.printerId);
    if (view === null) return { ok: false, reason: 'printer_gone' };
    if (view.mode !== 'auto') return { ok: false, reason: 'not_auto' };
    const hurdle = startHurdles(view)[0];
    if (hurdle !== undefined) return { ok: false, reason: hurdle };
    if (deps.holds(view.id)) return { ok: false, reason: 'start_in_progress' };
    const openRun = (await deps.runs.open(view.id)) !== null;
    const preparing = screenPreparationHeat(deps, view, openRun);
    // The farm's own heat for a wait (spec 7.3a) is no one else's: the start heats on from it.
    const ownHeat = preparing || waitHeat(deps, view, openRun);
    if (stateOf(view, now, null, ownHeat).kind !== 'ready') {
      return { ok: false, reason: 'not_ready' };
    }
    let row: Awaited<ReturnType<QueueRepository['row']>>;
    try {
      row = await deps.queues.row(decision.rowId);
    } catch (error) {
      if (error instanceof QueueRuleError) return { ok: false, reason: 'row_gone' };
      throw error;
    }
    if (!row.plateIds.includes(decision.plateId)) return { ok: false, reason: 'row_mismatch' };
    if (row.orderId !== null && (await deps.orders.get(row.orderId))?.state !== 'active') {
      return { ok: false, reason: 'row_closed' };
    }
    if (row.done || !rowNeedsPlate(row.progress)) return { ok: false, reason: 'row_done' };
    const version = await deps.plates.version(decision.versionId);
    if (version === null || version.plateId !== decision.plateId) {
      return { ok: false, reason: 'version_gone' };
    }
    const onTool = viewForSlots(view, version.slots);
    const toolHurdle = startHurdles(onTool)[0];
    if (toolHurdle !== undefined) return { ok: false, reason: toolHurdle };
    const refusal = (await versionRefusals(view, version.id, ownHeat)).refusals[0];
    if (refusal !== undefined) return { ok: false, reason: refusal };
    if (deps.blocks.featureOn()) {
      const waitsForBlock = decision.printAt.getTime() > now.getTime();
      const blocked = deps.blocks.schedule.at(view.id, now).blocking.length > 0;
      if (blocked && !waitsForBlock) return { ok: false, reason: 'print_blocked' };
      if (!deps.blocks.schedule.printFits(view.id, decision.printAt, decision.endsAt)) {
        return { ok: false, reason: 'print_blocked' };
      }
    }
    const slots = severalTools(version)
      ? (await toolSlots(view, version)).slots
      : loadedSlots(onTool.spool, version.slots.length);
    return { ok: true, slots, ...(preparing ? { overPreparationHeat: true } : {}) };
  };
}

/**
 * What a confirmation shows for a start that waits (spec 10.4): the spool on the printer with the
 * farm's name for its colour, or what each head holds for a plate that several print, and the
 * plate's slots whose filament profile is linked to no filament, each with the links the farm
 * proposes for it.
 */
export function confirmDetails(deps: {
  farm: Pick<PlayerCheckDeps['farm'], 'view'>;
  plates: Pick<PlayerCheckDeps['plates'], 'version'>;
  colours: Pick<
    ColourRepository,
    'getProfile' | 'linkSuggestions' | 'listNamed' | 'listProfiles' | 'namedFilaments'
  >;
  effects: Pick<EffectRepository, 'list'>;
  spoolman: LinkSuggestionDeps['spoolman'];
  settings: Pick<SettingsService, 'farm'>;
}) {
  return async function details(decision: StartDecision): Promise<ConfirmDetails> {
    const version = await deps.plates.version(decision.versionId);
    const view = deps.farm.view(decision.printerId);
    const slots = version?.slots ?? [];
    const heads = view === null ? [] : headStarts(view, slots);
    const several = heads.length > 1;
    const spool = view === null || several ? null : viewForSlots(view, slots).spool;
    const settings = effectiveSettings(await deps.settings.farm(), {});
    const names =
      spool === null && !several
        ? new Map<string, string>()
        : await colourNamesOf(deps.colours, deps.effects, settings.language);
    const shown = (loaded: Spool): ConfirmSpool => {
      const colourName = spoolColourName(loaded, names);
      return {
        spoolId: loaded.id,
        filamentId: loaded.filamentId,
        material: loaded.material,
        colour: loaded.colour,
        colourName,
        label: spoolDetailText(spoolLabelParts({ ...loaded, colourName }, settings)),
      };
    };
    const listed = heads.some(({ holds }) => (holds.untracked ?? null) !== null);
    const [profiles, named] =
      several && listed
        ? await Promise.all([deps.colours.listProfiles(), deps.colours.listNamed()])
        : [[], []];
    const colours = new Map(named.map(({ id, name }) => [id, name]));
    const inWords = (list: UntrackedFilament | null | undefined) =>
      list == null ? null : (untrackedSpool(list.entries, profiles, colours)?.material ?? null);
    const unmapped: Array<Omit<ConfirmDetails['unmappedSlots'][number], 'suggestion'>> = [];
    for (const { tool, slot } of toolsOfSlots(slots)) {
      const profile = await deps.colours.getProfile(slot.filamentProfileId);
      if (profile === null || profile.filamentIds.length > 0) continue;
      unmapped.push({
        slot: slot.slot,
        tool: heads.some((head) => head.tool === tool) ? tool : null,
        filamentProfileId: profile.id,
        filamentProfileName: profile.name,
      });
    }
    const suggestions = unmapped.length === 0 ? null : await linkSuggestions(deps);
    const nameOf = suggestions === null ? null : await filamentNames(deps, settings.language);
    const suggestionFor = (profileId: string) => {
      const suggestion = suggestions?.get(profileId);
      if (suggestion === undefined || nameOf === null) return null;
      const filaments = suggestion.filamentIds.map((id) => ({ id, name: nameOf(id) }));
      return { ...suggestion, filaments };
    };
    return {
      loadedSpool: spool === null ? null : shown(spool),
      loadedTools: several
        ? heads.flatMap(({ tool, holds }) =>
            tool === null
              ? []
              : [
                  {
                    tool,
                    spool: holds.spool === null ? null : shown(holds.spool),
                    untracked: inWords(holds.untracked),
                  },
                ],
          )
        : [],
      unmappedSlots: unmapped.map((slot) => ({
        ...slot,
        suggestion: suggestionFor(slot.filamentProfileId),
      })),
    };
  };
}
