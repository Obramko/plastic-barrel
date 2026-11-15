import { ChevronDown } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import type { PlateChoice, RefusedPlate } from './queries.ts';
import { useRefusalText } from './refusals.ts';

/**
 * The plates of the printer's own profile that do not print on it, one each: not another profile's
 * plates, which a file never prints on, and not a newer version of a plate that prints all the same.
 * `printerRefusals` stop every plate alike, so they do not single one out.
 */
export function cannotPrintHere(
  refused: readonly RefusedPlate[],
  printable: readonly Pick<PlateChoice, 'plateId'>[],
  printerRefusals: readonly string[],
): RefusedPlate[] {
  const prints = new Set(printable.map((choice) => choice.plateId));
  const byPlate = new Map<string, RefusedPlate>();
  for (const entry of refused) {
    if (prints.has(entry.plateId) || entry.refusals.includes('other_profile')) continue;
    const own = entry.refusals.filter((refusal) => !printerRefusals.includes(refusal));
    if (own.length === 0) continue;
    // The plate's own entry comes after those of its newer versions: it speaks for the plate.
    byPlate.set(entry.plateId, { ...entry, refusals: own });
  }
  return [...byPlate.values()];
}

/** Plates a person may look for and not find in the picker, with why they are not there. */
export function CannotPrintHere({
  printerName,
  plates,
  defaultExpanded = false,
}: {
  printerName: string;
  plates: readonly RefusedPlate[];
  defaultExpanded?: boolean;
}) {
  const { t } = useLingui();
  const refusalText = useRefusalText(printerName);
  if (plates.length === 0) return null;
  const count = plates.length;
  // A native disclosure: it needs no script of its own on the farm and printer pages.
  return (
    <details open={defaultExpanded} className="group flex min-w-0 flex-col">
      <summary className="-ml-1 flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-control px-1 text-muted outline-brass-hi hover:text-text focus-visible:outline-2 [&::-webkit-details-marker]:hidden">
        <ChevronDown
          size={16}
          aria-hidden="true"
          className="-rotate-90 shrink-0 group-open:rotate-0"
        />
        {t({
          message: plural(count, {
            one: `# plate cannot print on ${printerName}`,
            other: `# plates cannot print on ${printerName}`,
          }),
        })}
      </summary>
      <ul className="m-0 flex list-none flex-col p-0 pl-6">
        {plates.map((plate) => (
          <li key={plate.plateId} className="flex flex-col gap-0.5 border-rule border-t py-2">
            <span className="font-medium">{plate.plateName}</span>
            {plate.refusals.map((refusal) => (
              <span key={refusal} className="text-meta text-muted">
                {refusalText(refusal, plate.bedOverrun)}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </details>
  );
}
