import { candidatesOf } from './candidates.ts';
import { togetherSentence } from './explain.ts';
import type { DecideInput, NothingDecision, TogetherWait } from './model.ts';
import { eligible } from './walk.ts';

/**
 * The printers that wait before they choose (spec 7.3a): each one cleared less than its location's
 * `togetherS` ago while another printer there still has a plate waiting for a person in the visit
 * under way, and that has something it could print. Each says until when it waits at most, for whom,
 * and the lowest bed temperature among its candidates, which it may heat to meanwhile. The printers
 * not listed are decided as usual; once the visit has nothing left to clear, those of one visit are
 * decided in one run.
 */
export function waitsTogether(input: DecideInput): NothingDecision[] {
  const now = input.now.getTime();
  return eligible(input).flatMap((printer) => {
    const location = input.locations.get(printer.locationId);
    const togetherS = location?.togetherS ?? 0;
    const clearedAt = printer.clearedAt ?? null;
    if (location === undefined || togetherS <= 0 || clearedAt === null) return [];
    const until = new Date(clearedAt.getTime() + togetherS * 1000);
    if (until.getTime() <= now) return [];
    const withPrinterIds = (location.clearing ?? []).filter((id) => id !== printer.id);
    if (withPrinterIds.length === 0) return [];
    const set = candidatesOf(printer, input, new Map());
    if (set.candidates.length === 0) return [];
    const temperatures = set.candidates.flatMap((candidate) => {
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
