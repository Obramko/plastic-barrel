import { Trans, useLingui } from '@lingui/react/macro';
import { Select } from '../../ui/Select.tsx';
import type { AllocationLine, PreviewBatch } from './queries.ts';

const NO_ORDER = 'no-order';

/** "batch 2 of Cat wands". */
export function useBatchName(): (batch: Pick<PreviewBatch, 'batchNumber' | 'orderName'>) => string {
  const { t } = useLingui();
  return ({ batchNumber, orderName }) => t`batch ${batchNumber} of ${orderName}`;
}

/** What the lines need to name a part and offer another batch: a start preview has both. */
export interface AllocationChoices {
  batches: PreviewBatch[];
  names: { parts: Record<string, string> };
}

export interface AllocationLinesProps {
  lines: AllocationLine[];
  preview: AllocationChoices;
  onChange: (index: number, line: AllocationLine) => void;
}

/** "Where the parts go": a line per part, another open batch or no order (spec 5.2). */
export function AllocationLines({ lines, preview, onChange }: AllocationLinesProps) {
  const { t } = useLingui();
  const batchName = useBatchName();
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="m-0 font-semibold text-base">
        <Trans>Where the parts go</Trans>
      </h3>
      <ul className="m-0 flex list-none flex-col p-0">
        {lines.map((line, index) => {
          const name = preview.names.parts[line.partId] ?? '';
          const { count } = line;
          const options = preview.batches.filter((batch) => batch.partId === line.partId);
          const chosen = options.find((batch) => batch.batchId === line.batchId);
          const left = chosen?.remaining ?? 0;
          return (
            <li
              key={`${line.partId}-${line.batchId ?? index}`}
              className="grid grid-cols-[minmax(0,1fr)] items-center gap-x-4 gap-y-1 border-rule border-t py-2 desk:grid-cols-[1fr_minmax(0,20rem)]"
            >
              <span>{t`${count} × ${name}`}</span>
              <Select
                label={t`Where ${name} goes`}
                labelHidden
                layout="stacked"
                value={line.batchId ?? NO_ORDER}
                options={[
                  ...options.map((batch) => ({ id: batch.batchId, label: batchName(batch) })),
                  { id: NO_ORDER, label: t`No order: to free stock` },
                ]}
                onChange={(value) => {
                  const batch = options.find((candidate) => candidate.batchId === value);
                  onChange(index, {
                    ...line,
                    orderId: batch?.orderId ?? null,
                    batchId: batch?.batchId ?? null,
                  });
                }}
                {...(chosen === undefined ? {} : { description: t`Needs ${left} more.` })}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
