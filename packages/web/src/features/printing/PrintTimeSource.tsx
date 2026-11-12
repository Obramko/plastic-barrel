import { Layers, RecentlyViewed } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Dialog, DialogTrigger, Popover, Tooltip, TooltipTrigger } from 'react-aria-components';
import type { PrinterView } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { useDuration } from '../files/describe.tsx';

export interface PrintTimeSourceProps {
  /** Whether the time beside it comes from the version's finished prints, not from the slicer. */
  fromHistory: boolean;
  /** The slicer's time, named in the explanation of a time from finished prints; null to leave it out. */
  slicerS: number | null;
  /**
   * False inside a link or a button, which cannot hold another control: the mark then explains
   * itself only through its title.
   */
  interactive?: boolean;
}

/**
 * Where a print time comes from, as an icon beside it (scheduler spec 17.7): the median of the
 * version's finished prints, or the slicer's estimate. Hovering explains it; on a phone a tap does.
 */
export function PrintTimeSource({
  fromHistory,
  slicerS,
  interactive = true,
}: PrintTimeSourceProps) {
  const { t } = useLingui();
  const duration = useDuration();
  // A time stays on one line in the explanation.
  const slicer = slicerS === null ? null : duration(slicerS).replaceAll(' ', '\u00a0');
  const label = fromHistory ? t`Time from finished prints` : t`Time from the slicer`;
  const text = fromHistory
    ? slicer === null
      ? t`Median of the last finished prints of this version (up to five), pauses left out.`
      : t`Median of the last finished prints of this version (up to five), pauses left out. Slicer: ${slicer}.`
    : t`The slicer’s estimate from the file. This version has no finished prints yet.`;
  const Icon = fromHistory ? RecentlyViewed : Layers;
  if (!interactive) {
    return (
      <span className="inline-flex shrink-0 text-muted" title={text}>
        <Icon size={16} aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  return (
    <DialogTrigger>
      <TooltipTrigger delay={300}>
        <Button
          variant="quiet"
          size="icon"
          aria-label={label}
          // The button keeps its 44 px target without making the line taller.
          className="-my-3 -mx-3.5"
        >
          <Icon size={16} aria-hidden="true" />
        </Button>
        <Tooltip offset={4} className="surface max-w-72 px-3 py-2 text-meta shadow-surface">
          {text}
        </Tooltip>
      </TooltipTrigger>
      <Popover
        placement="top"
        className="surface w-72 max-w-[calc(100vw-2rem)] p-3 text-meta shadow-surface"
      >
        <Dialog aria-label={label} className="outline-none">
          {text}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

/**
 * Where the end of a printer's print comes from: the print time of the run's version from its
 * finished prints when the server counted with it, else the slicer's estimate in the file.
 */
export function PrinterTimeSource({
  printer,
  interactive = true,
}: {
  printer: Pick<PrinterView, 'historyTotalS' | 'snapshot'>;
  interactive?: boolean;
}) {
  return (
    <PrintTimeSource
      fromHistory={printer.historyTotalS != null}
      slicerS={printer.snapshot.job.estimatedTotalS}
      interactive={interactive}
    />
  );
}
