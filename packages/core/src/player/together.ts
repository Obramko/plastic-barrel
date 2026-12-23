import { type Candidate, type CandidateSet, candidatesOf } from './candidates.ts';
import { lands, standing } from './choose.ts';
import { playerCandidates } from './dates.ts';
import { togetherSentence } from './explain.ts';
import type {
  DecideInput,
  DecideLocation,
  DecidePrinter,
  NothingDecision,
  TogetherWait,
} from './model.ts';
import { eligible, queueCandidates } from './walk.ts';

/**
 * The candidates that could still win for a printer that may wait `waitMs` more, whatever the other
 * printers of its visit choose (spec 7.3a): the variants that stand for their rows (7.3d), among all
 * of them and among those that land in a planned visit, started now or at the end of the wait. Any
 * other variant loses to a longer one of its row. An outside scheduler follows no such rule: it may
 * take any plate of the queue the printer reached.
 */
function couldWin(
  printer: DecidePrinter,
  set: CandidateSet,
  waitMs: number,
  input: DecideInput,
  location: DecideLocation,
): Candidate[] {
  const queue = set.queueId === null ? undefined : input.queues.get(set.queueId);
  if (queue !== undefined && queue.schedulerId !== 'player') {
    return queueCandidates(queue, printer, input, new Map());
  }
  const landing = (laterMs: number) =>
    set.candidates.filter(
      (one) => lands(new Date(one.readyAt.getTime() + laterMs), location) !== null,
    );
  return [set.candidates, landing(0), landing(waitMs)].flatMap(
    (pool) => standing(pool, location).kept,
  );
}

/**
 * The printers that wait before they choose (spec 7.3a): each one cleared less than its location's
 * `togetherS` ago, with more than one plate that could win, while another printer there still has a
 * plate waiting for a person in the visit under way and will choose one of its own after it. Each
 * says until when it waits at most, for whom, and the lowest bed temperature among its candidates,
 * which it may heat to meanwhile. The printers not listed are decided as usual; once the visit has
 * nobody left to wait for, those of one visit are decided in one run.
 */
export function waitsTogether(input: DecideInput): NothingDecision[] {
  const now = input.now.getTime();
  const awaited = eligible({ ...input, printers: input.clearing ?? [] }).filter(
    (printer) => candidatesOf(printer, input, new Map()).candidates.length > 0,
  );
  return eligible(input).flatMap((printer) => {
    // A file that goes on or ends with the pass under way cannot wait for anybody.
    if (printer.loop !== undefined) return [];
    const location = input.locations.get(printer.locationId);
    const togetherS = location?.togetherS ?? 0;
    const clearedAt = printer.clearedAt ?? null;
    if (location === undefined || togetherS <= 0 || clearedAt === null) return [];
    const until = new Date(clearedAt.getTime() + togetherS * 1000);
    if (until.getTime() <= now) return [];
    const withPrinterIds = awaited.flatMap((other) =>
      other.id === printer.id || other.locationId !== printer.locationId ? [] : [other.id],
    );
    if (withPrinterIds.length === 0) return [];
    const set = playerCandidates(printer, input, new Map());
    const plateIds = couldWin(printer, set, until.getTime() - now, input, location).map(
      (one) => one.plateId,
    );
    if (new Set(plateIds).size < 2) return [];
    // With the plates the nearest date set aside: another printer may take the last one it lacks.
    const temperatures = [...set.candidates, ...set.dropped].flatMap((candidate) => {
      const bedTempC = input.plates.get(candidate.plateId)?.bedTempC;
      return bedTempC === undefined || bedTempC <= 0 ? [] : [bedTempC];
    });
    const wait: TogetherWait = {
      until,
      withPrinterIds,
      bedTempC: temperatures.length === 0 ? null : Math.min(...temperatures),
    };
    return [
      {
        kind: 'nothing',
        printerId: printer.id,
        why: 'together',
        passedOver: set.passedOver,
        together: wait,
        sentence: togetherSentence(printer, wait, input, location.zone),
      },
    ];
  });
}
