import {
  type DecideInput,
  type Decision,
  type Forecast,
  type NothingDecision,
  nothingSentence,
} from '@plastic-barrel/core';
import type { PlayerSnapshot } from './player-input.ts';

export interface SchedulerNextDeps {
  /** The player's snapshot of the farm as it is, the one the time bars play. */
  snapshot(): Promise<PlayerSnapshot>;
  /** Each of these printers decided as if it alone were ready now. */
  suggestEach(
    printerIds: readonly string[],
  ): Promise<{ decisions: Decision[]; input: DecideInput }>;
  /** The forecast the time bars play for a location; null for a location the farm does not know. */
  forecast(snapshot: PlayerSnapshot, locationId: string): Promise<Forecast | null>;
}

/** What a printer takes next. */
export interface NextDecision {
  decision: Decision;
  /**
   * For a printer that prints or waits to be cleared: when the forecast clears it, so the decision
   * is the forecast's. Null for a free printer, decided as if ready now.
   */
  clearedAt: Date | null;
  /** What the decision was made on, for the names and the spool its answer carries. */
  input: DecideInput;
}

/**
 * What each printer takes next (scheduler rethink spec 14.4, the tiles' "Next"). A free printer is
 * decided as if it alone were ready now. A printer that prints or waits for a person is free only
 * when a visit clears it, so its answer is its first planned start in its location's forecast, the
 * one the time bars draw; when the forecast starts nothing on it, its first decision of nothing
 * there. The answers keep the order of `printerIds`.
 */
export async function schedulerNext(
  deps: SchedulerNextDeps,
  printerIds: readonly string[],
): Promise<NextDecision[]> {
  const snapshot = await deps.snapshot();
  const played = new Map(snapshot.auto.map((printer) => [printer.id, printer]));
  const busy = printerIds.filter((id) => snapshot.waiting.has(id) && played.has(id));
  const free = printerIds.filter((id) => !busy.includes(id));
  const locationIds = [...new Set(busy.map((id) => played.get(id)?.locationId ?? ''))];
  const [suggested, forecasts] = await Promise.all([
    free.length === 0 ? null : deps.suggestEach(free),
    Promise.all(
      locationIds.map(async (id) => [id, await deps.forecast(snapshot, id)] as const),
    ).then((pairs) => new Map(pairs)),
  ]);
  const answers = new Map<string, NextDecision>();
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
    const visit = forecast?.visits.find((one) => one.printerIds.includes(id));
    const clearedAt = visit?.at ?? snapshot.waiting.get(id) ?? null;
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
  return printerIds.flatMap((id) => {
    const answer = answers.get(id);
    return answer === undefined ? [] : [answer];
  });
}
