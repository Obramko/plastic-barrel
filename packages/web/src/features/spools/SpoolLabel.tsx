import { Trans, useLingui } from '@lingui/react/macro';
import type { SpoolLabelSettings } from '@plastic-barrel/core';
import { Fragment, type ReactNode } from 'react';
import { type GramsLeft, SpoolGramsSource, useShownGrams } from './SpoolGrams.tsx';
import { SpoolSwatch } from './SpoolSwatch.tsx';
import { type LabelSpool, useSpoolLabel } from './spoolLabel.ts';

/**
 * A spool as the whole app shows it (spool label design): its colours, the first line the farm chose,
 * and a second line of the maker, the number, the comment and the grams left. The second line wraps
 * between whole fields. `tile` keeps the first line alone, for a farm-page tile.
 */
export function SpoolLabel({
  spool,
  left,
  printerId,
  size = 'line',
  extra,
  settings,
}: {
  spool: LabelSpool;
  /** The grams left, the end of the second line; null when not shown here. */
  left: GramsLeft | null;
  /** The printer the page is about, for the words on corrected grams. */
  printerId?: string | undefined;
  size?: 'line' | 'tile';
  /** A line under the label, such as the colours of a multi-colour filament in words. */
  extra?: ReactNode;
  /** Settings to draw with in place of the farm's, for an example of choices not saved yet. */
  settings?: SpoolLabelSettings;
}) {
  const { t } = useLingui();
  const look = useSpoolLabel(settings)(spool);
  const { parts } = look;
  const shown = useShownGrams(left ?? { remainingG: null });
  if (size === 'tile') {
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <SpoolSwatch hexes={look.hexes} kind={look.kind} size="tile" />
        <span className="min-w-0 truncate text-meta text-muted" title={parts.title}>
          {parts.title}
        </span>
      </span>
    );
  }
  const fields: Array<{ key: string; text: ReactNode }> = [];
  if (parts.manual) fields.push({ key: 'manual', text: <Trans>Entered by hand</Trans> });
  if (parts.vendor !== null) fields.push({ key: 'vendor', text: parts.vendor });
  if (parts.number !== null) fields.push({ key: 'number', text: `№${parts.number}` });
  if (parts.comment !== null) fields.push({ key: 'comment', text: parts.comment });
  const leftText = (left: number) => t`≈ ${left} g left`;
  if (left !== null && shown.grams !== null) {
    fields.push({
      key: 'left',
      text: (
        <>
          {leftText(Math.round(shown.grams))}{' '}
          <SpoolGramsSource spool={left} printerId={printerId} shown={shown} />
        </>
      ),
    });
  }
  return (
    <span className="flex min-w-0 items-center gap-3">
      <SpoolSwatch hexes={look.hexes} kind={look.kind} />
      <span className="flex min-w-0 flex-col">
        <span className="font-medium text-label">{parts.title}</span>
        {fields.length > 0 && (
          <span data-testid="spool-label-details" className="text-meta text-muted">
            {fields.map((field, i) => (
              <Fragment key={field.key}>
                {i > 0 && ' · '}
                <span className="whitespace-nowrap">{field.text}</span>
              </Fragment>
            ))}
          </span>
        )}
        {extra}
      </span>
    </span>
  );
}
