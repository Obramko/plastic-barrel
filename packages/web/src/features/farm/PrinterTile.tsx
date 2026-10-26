import { Construction, Location, Tools, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { formatPosition } from './position.ts';
import {
  useCheckReason,
  useHeaterText,
  useModeLabel,
  useOfflineReason,
  useStateLook,
} from './states.tsx';
import { secondsUntil, useTimeText } from './time.ts';

export function ProgressBar({ progress, label }: { progress: number; label: string }) {
  const percent = Math.round(progress * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className="well h-1.5 overflow-hidden rounded-[3px]"
    >
      <span
        className="block h-1.5 rounded-[3px] bg-linear-to-b from-[#7cc3ee] to-[#4e9fd3]"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/** Progress, end time and time left of a running print, or a note that it has no estimate yet. */
export function PrintProgress({ printer, now }: { printer: PrinterView; now: Date }) {
  const { t } = useLingui();
  const time = useTimeText();
  const { progress } = printer.snapshot.job;
  return (
    <div className="flex flex-col gap-1.5">
      {progress !== null && <ProgressBar progress={progress} label={t`Progress`} />}
      <div className="mono flex justify-between gap-2 text-cap">
        <span>{progress === null ? '' : `${Math.round(progress * 100)}%`}</span>
        {printer.endsAt === null ? (
          <span className="text-muted">
            <Trans>No end time yet</Trans>
          </span>
        ) : (
          <span className="inline-flex gap-2">
            <span className="font-medium text-text">
              {time.clock(new Date(printer.endsAt), now)}
            </span>
            <span className="text-muted">
              {time.left(secondsUntil(new Date(printer.endsAt), now))}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}

export function Tag({ children }: { children: string }) {
  return (
    <span className="mono rounded-[4px] px-1.5 py-px text-[11px] text-faint shadow-[inset_0_0_0_1px_#343841]">
      {children}
    </span>
  );
}

export interface PrinterTileProps {
  printer: PrinterView;
  now: Date;
  /** Shown as a "Set position" button for printers that are not on the shelf yet. */
  onSetPosition?: (printer: PrinterView) => void;
}

/** One printer on the shelf: its state and what it is doing. The whole tile leads to the printer page. */
export function PrinterTile({ printer, now, onSetPosition }: PrinterTileProps) {
  const { t } = useLingui();
  const look = useStateLook()(printer.state);
  const checkReason = useCheckReason();
  const offlineReason = useOfflineReason()(printer);
  const heaters = useHeaterText()(printer);
  const mode = useModeLabel()(printer.mode);
  const titleId = useId();
  const { job, stateMessage } = printer.snapshot;
  const Icon = look.icon;
  const name = printer.name;

  let detail: string | null = null;
  if (printer.state === 'offline') detail = offlineReason;
  else if (printer.state === 'error') detail = stateMessage;
  else if (printer.state === 'heating') detail = heaters.join(', ') || null;

  const showsJob =
    printer.state === 'printing' ||
    printer.state === 'paused' ||
    printer.state === 'awaiting_clear';

  return (
    <article
      aria-labelledby={titleId}
      className="nested relative flex min-h-[156px] min-w-0 flex-col gap-2 p-3 hover:bg-[#262931]"
    >
      <div className="flex items-baseline justify-between gap-2">
        {/* The link covers the whole tile; the buttons inside sit above it. */}
        <Link
          id={titleId}
          to="/printers/$printerId"
          params={{ printerId: printer.id }}
          className="min-w-0 truncate font-semibold text-[15px] text-text no-underline after:absolute after:inset-0 after:rounded-nested after:content-['']"
        >
          {name}
        </Link>
        {printer.grid !== null && (
          <span className="mono shrink-0 text-[12px] text-faint">
            {formatPosition(printer.grid)}
          </span>
        )}
      </div>

      <div className={`flex items-center gap-1.5 font-medium ${look.tone}`}>
        <Icon size={16} aria-hidden="true" className="shrink-0" />
        <span>{look.label}</span>
      </div>

      {detail !== null && <div className="text-cap text-muted">{detail}</div>}

      {printer.state === 'printing' && <PrintProgress printer={printer} now={now} />}

      {showsJob && job.filename !== null && (
        <div className="mono truncate text-[12px] text-faint">{job.filename}</div>
      )}

      <div className="mt-auto flex flex-col gap-2">
        {printer.needsCheck !== null && (
          <div className="flex items-center gap-1.5 rounded-well bg-check-tint px-2 py-1.5 font-medium text-[12px] text-check">
            <WarningAlt size={16} aria-hidden="true" className="shrink-0" />
            <span className="flex flex-col">
              <span className="font-semibold">
                <Trans>Needs a check</Trans>
              </span>
              <span className="font-normal text-[#e9b892]">
                {checkReason(printer.needsCheck.reason)}
              </span>
            </span>
          </div>
        )}
        {(mode !== null || printer.tags.length > 0) && (
          <div className="flex flex-wrap items-center gap-1">
            {mode !== null && (
              <span className="inline-flex items-center gap-1 rounded-[5px] bg-[#2e323b] px-2 py-0.5 font-medium text-[12px] text-text">
                {printer.mode === 'manual' ? (
                  <Tools size={12} aria-hidden="true" />
                ) : (
                  <Construction size={12} aria-hidden="true" />
                )}
                {mode}
              </span>
            )}
            {printer.tags.map((tag) => (
              <Tag key={tag}>{tag}</Tag>
            ))}
          </div>
        )}
        {onSetPosition !== undefined && (
          <Button
            onPress={() => onSetPosition(printer)}
            aria-label={t`Set position for ${name}`}
            className="relative z-[1] self-start"
          >
            <Location size={16} aria-hidden="true" />
            <Trans>Set position</Trans>
          </Button>
        )}
      </div>
    </article>
  );
}
