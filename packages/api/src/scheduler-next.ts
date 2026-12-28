import {
  type DecideInput,
  type Decision,
  type Forecast,
  type NothingDecision,
  nothingSentence,
  type StartDecision,
} from '@plastic-barrel/core';
import type { PlayerSnapshot } from './player-input.ts';
import type { ConfirmDetails } from './player-runtime.ts';

export interface SchedulerNextDeps {
  /** The player's snapshot of the farm as it is, the one the time bars play. */
  snapshot(): Promise<PlayerSnapshot>;
  /** Each of these printers decided as if it alone were ready now. */
  suggestEach(
    printerIds: readonly string[],
  ): Promise<{ decisions: Decision[]; input: DecideInput }>;
  /**
   * Why the farm starts nothing now on the printers it holds back: a wait for the rest of the visit
   * (`visitWaits`, spec 7.3a) and heat with no print behind it (`heldByHeat`).
   */
  held?(): Promise<NothingDecision[]>;
  /** The forecast the time bars play for a location; null for a location the farm does not know. */
  forecast(snapshot: PlayerSnapshot, locationId: string): Promise<Forecast | null>;
  /** What a person has to know to confirm a start; none are explained when left out. */
  details?(decision: StartDecision): Promise<ConfirmDetails>;
}

/** The waits for the rest of a visit (spec 7.3a) among what a run decided. */
export function visitWaits(decisions: readonly Decision[]): NothingDecision[] {
  return decisions.flatMap((one) =>
    one.kind === 'nothing' && one.why === 'together' ? [one] : [],
  );
}

/** What a printer takes next. */
export interface NextDecision {
  decision: Decision;
  /**
   * For a printer that prints or waits to be cleared: when the forecast clears it, so the decision
   * is the forecast's. Null for a free printer, decided as if ready now.
   */
  clearedAt: Date | null;
  /**
   * For a start that will wait for a person: what they have to know, by the filament on the printer
   * now. Null for any other.
   */
  details: ConfirmDetails | null;
  /** What the decision was made on, for the names and the spool its answer carries. */
  input: DecideInput;
}

/**
 * What each printer takes next (scheduler rethink spec 14.4, the tiles' "Next"). A free printer is
 * decided as if it alone were ready now. A printer that prints, waits for a person or measures its
 * bed is free only once the forecast frees it, so its answer is its first planned start in its
 * location's forecast, the one the time bars draw; when the forecast starts nothing on it, its
 * first decision of nothing there. A free printer the farm holds back says why instead. The answers
 * keep the order of `printerIds`.
 */
export async function schedulerNext(
  deps: SchedulerNextDeps,
  printerIds: readonly string[],
): Promise<NextDecision[]> {
  const snapshot = await deps.snapshot();
  const played = new Map(snapshot.auto.map((printer) => [printer.id, printer]));
  // A printer that waits for a person or measures its bed is free only once the forecast frees it.
  const waits = (id: string) =>
    snapshot.waiting.has(id) ||
    snapshot.held?.has(id) === true ||
    snapshot.busyUntil?.has(id) === true;
  const busy = printerIds.filter((id) => waits(id) && played.has(id));
  // A wait the last run decided is over once its printer is no longer ready.
  const ready = new Set(snapshot.input.printers.map((printer) => printer.id));
  const held = new Map(
    ((await deps.held?.()) ?? [])
      .filter(({ printerId, why }) => why !== 'together' || ready.has(printerId))
      .map((decision) => [decision.printerId, decision]),
  );
  const free = printerIds.filter((id) => !busy.includes(id) && !held.has(id));
  const locationIds = [...new Set(busy.map((id) => played.get(id)?.locationId ?? ''))];
  const [suggested, forecasts] = await Promise.all([
    free.length === 0 ? null : deps.suggestEach(free),
    Promise.all(
      locationIds.map(async (id) => [id, await deps.forecast(snapshot, id)] as const),
    ).then((pairs) => new Map(pairs)),
  ]);
  const answers = new Map<string, Omit<NextDecision, 'details'>>();
  for (const [id, decision] of held) {
    if (!busy.includes(id)) answers.set(id, { decision, clearedAt: null, input: snapshot.input });
  }
  for (const decision of suggested?.decisions ?? []) {
    answers.set(decision.printerId, {
      decision,
      clearedAt: null,
      input: suggested?.input ?? snapshot.input,
    });
  }
  // The forecast plays every printer of `auto`; the snapshot's own printers are only the ready ones.
  const forecastInput: DecideInput = { ...snapshot.input, printers: snapshot.auto };
  for (const id of busy) {
    const printer = played.get(id);
    if (printer === undefined) continue;
    const forecast = forecasts.get(printer.locationId) ?? null;
    // The visit that clears it: for a paused print, the one after the print has gone on to its end.
    const visit = forecast?.visits.find((one) =>
      one.visit.printers.some((printer) => printer.printerId === id && printer.action === 'clear'),
    );
    const clearedAt = visit?.at ?? snapshot.waiting.get(id) ?? snapshot.busyUntil?.get(id) ?? null;
    // The forecast stops once the queues need nothing more: this printer gets nothing from them.
    const nothing: NothingDecision = {
      kind: 'nothing',
      printerId: id,
      why: 'empty',
      passedOver: [],
      sentence: '',
    };
    const decision = forecast?.next.get(id) ?? {
      ...nothing,
      sentence: nothingSentence(nothing, printer),
    };
    answers.set(id, { decision, clearedAt, input: forecastInput });
  }
  const explain = async ({ decision }: Pick<NextDecision, 'decision'>) =>
    decision.kind === 'start' && decision.awaitsConfirmation.length > 0
      ? ((await deps.details?.(decision)) ?? null)
      : null;
  return Promise.all(
    printerIds
      .flatMap((id) => answers.get(id) ?? [])
      .map(async (answer) => ({ ...answer, details: await explain(answer) })),
  );
}
