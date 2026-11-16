import {
  InProgress,
  Link as LinkIcon,
  PauseOutline,
  Printer,
  TrashCan,
  WarningAlt,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type Ref, useEffect, useRef, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { printersQuery } from '../../app/printers.ts';
import { useSettings } from '../../app/settings.ts';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { printProgress } from '../farm/attention.ts';
import { LoadState } from '../production/bits.tsx';
import { FileThumb } from './FilesNeedingAttention.tsx';
import { ONE_OFF_KEY, type OneOffFile, oneOffFilesQuery } from './queries.ts';

/** Rows shown before "Show N more" (plain printing 4.1). */
const FIRST_ROWS = 10;
const DAY_MS = 86_400_000;

/** "today 14:02", "yesterday 19:15" or "Oct 12, 09:15", and the same after a word: "on Oct 12 at 09:15". */
function useWhen() {
  const { t } = useLingui();
  const dates = useDates();
  const now = useNow(60_000);
  const dayOf = (at: Date) => {
    const day = dates.day(at);
    return day === dates.day(now)
      ? 'today'
      : day === dates.day(new Date(now.getTime() - DAY_MS))
        ? 'yesterday'
        : null;
  };
  return {
    now,
    /** "today 14:02". */
    short(iso: string): string {
      const at = new Date(iso);
      const time = dates.time(at);
      const day = dayOf(at);
      if (day === 'today') return t`today ${time}`;
      if (day === 'yesterday') return t`yesterday ${time}`;
      return dates.format(at, {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    },
    /** "today at 14:02", "on Oct 12 at 09:15". */
    phrase(iso: string): string {
      const at = new Date(iso);
      const time = dates.time(at);
      const day = dayOf(at);
      if (day === 'today') return t`today at ${time}`;
      if (day === 'yesterday') return t`yesterday at ${time}`;
      const date = dates.format(at, { day: 'numeric', month: 'short' });
      return t`on ${date} at ${time}`;
    },
  };
}

/** Who sent it, from where, for which printer profile and when: "Whiskers · from the slicer · …". */
function useOriginLine(): (file: OneOffFile) => string {
  const { t } = useLingui();
  const when = useWhen();
  const sources: Record<Exclude<OneOffFile['source'], 'slicer'>, string> = {
    browser: t`from the browser`,
    api: t`through the API`,
    printer: t`from a printer`,
  };
  const from = (file: OneOffFile) => {
    if (file.source !== 'slicer') return sources[file.source];
    const slicer = file.slicer;
    return slicer === null ? t`from the slicer` : t`from ${slicer}`;
  };
  return (file) =>
    [file.sentByName, from(file), file.profile?.name ?? null, when.short(file.createdAt)]
      .filter((part): part is string => part !== null && part !== '')
      // No break beside a dot: a line breaks inside a part, so no dot starts or ends a line.
      .join('\u00a0·\u00a0');
}

/** What became of the file: printing now, printed before, never, or why it starts nowhere. */
function FileState({ file }: { file: OneOffFile }) {
  const { t } = useLingui();
  const api = useApi();
  const when = useWhen();
  const printers = useQuery(printersQuery(api)).data;
  const run = file.openRun;
  if (run !== null) {
    const printerName = run.printerName;
    const view = printers?.find((entry) => entry.id === run.printerId);
    const progress = view === undefined ? null : printProgress(view);
    const percent = progress === null ? null : Math.round(progress * 100);
    if (run.state === 'paused') {
      return (
        <StatusMark
          icon={PauseOutline}
          tone="text-pause"
          truncate={false}
          label={
            percent === null
              ? t`Paused on ${printerName}`
              : t`Paused on ${printerName}, ${percent} %`
          }
        />
      );
    }
    return (
      <StatusMark
        icon={InProgress}
        tone="text-busy"
        truncate={false}
        label={
          run.state !== 'printing'
            ? t`Starting on ${printerName}`
            : percent === null
              ? t`Printing on ${printerName}`
              : t`Printing on ${printerName}, ${percent} %`
        }
      />
    );
  }
  if (file.cannotStart !== null) {
    return (
      <StatusMark
        icon={WarningAlt}
        tone="text-check"
        truncate={false}
        label={
          file.cannotStart === 'one_off_pause_change'
            ? t`Filament changes at a pause need a plate`
            : t`Sliced for another printer profile, so it starts on no printer`
        }
      />
    );
  }
  // A cancelled or failed run ran, but did not print the file.
  const last = file.lastPrinted;
  if (last === null || file.printedCount === 0) {
    return <span className="text-muted">{t`Not printed yet`}</span>;
  }
  const printerName = last.printerName;
  const ended = when.phrase(last.endedAt);
  return (
    <span className="text-muted">
      {t({
        message: plural(file.printedCount, {
          one: `Printed once, on ${printerName} ${ended}`,
          other: `Printed # times, last on ${printerName} ${ended}`,
        }),
      })}
    </span>
  );
}

/** "Removed in 12 days", for a farm that removes one-off files after a while. */
function RemovedIn({ at }: { at: string }) {
  const { t } = useLingui();
  const now = useNow(60_000);
  const days = Math.ceil((new Date(at).getTime() - now.getTime()) / DAY_MS);
  return (
    <span className="text-muted">
      {days <= 0
        ? t`Removed within the hour`
        : t({ message: plural(days, { one: 'Removed in # day', other: 'Removed in # days' }) })}
    </span>
  );
}

/** Whether a person may print the file once now: Print once is offered, and a link may open it. */
export function canPrintOnce(file: OneOffFile): boolean {
  return file.openRun === null && file.cannotStart === null;
}

function OneOffRow({
  file,
  rowRef,
  canPrint,
  canConfirm,
  onPrint,
  onLink,
  onDelete,
}: {
  file: OneOffFile;
  rowRef?: Ref<HTMLLIElement>;
  canPrint: boolean;
  canConfirm: boolean;
  onPrint: () => void;
  onLink: () => void;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  const origin = useOriginLine();
  const name = file.originalName;
  const printable = canPrint && canPrintOnce(file);
  return (
    <li
      ref={rowRef}
      tabIndex={-1}
      className="flex flex-col gap-3 border-rule border-t py-4 outline-brass-hi focus-visible:outline-2 focus-visible:outline-offset-2 desk:flex-row desk:items-center desk:justify-between"
    >
      <div className="flex min-w-0 gap-3">
        <FileThumb url={file.thumbnailUrl} />
        <div className="flex min-w-0 flex-col gap-1">
          <span className="mono wrap-anywhere">{name}</span>
          <span className="text-meta text-muted">{origin(file)}</span>
          <span className="flex flex-col items-start gap-1 text-meta">
            <FileState file={file} />
            {file.removeAt !== null && <RemovedIn at={file.removeAt} />}
          </span>
        </div>
      </div>
      {(printable || canConfirm) && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 desk:justify-end">
          {printable && (
            <Button className="grow desk:grow-0" onPress={onPrint}>
              <Printer size={16} aria-hidden="true" />
              <Trans>Print once</Trans>
            </Button>
          )}
          {canConfirm && (
            <>
              <Button className="grow desk:grow-0" onPress={onLink}>
                <LinkIcon size={16} aria-hidden="true" />
                <Trans>Link to a plate…</Trans>
              </Button>
              <Button
                variant="quietDanger"
                size="icon"
                aria-label={t`Delete ${name}`}
                onPress={onDelete}
              >
                <TrashCan size={16} aria-hidden="true" />
              </Button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * One-off files on the plates screen (plain printing 4.1): files printed without a plate or parts,
 * newest first, ten and then the rest on request. Each row says who sent it, from where and when,
 * and what became of it, with **Print once** for people who start prints and **Link to a plate…**
 * and **Delete** for people who confirm files. Absent when there are none.
 */
export function OneOffFiles({
  canPrint,
  canConfirm,
  onPrint,
  onLink,
}: {
  canPrint: boolean;
  canConfirm: boolean;
  onPrint: (file: OneOffFile) => void;
  onLink: (file: OneOffFile) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const files = useQuery(oneOffFilesQuery(api));
  const keepDays = useSettings().data?.effective.oneOffKeepDays ?? 0;
  const [all, setAll] = useState(false);
  /** The first row "Show N more" brought, which takes the focus from the button that went away. */
  const firstMore = useRef<HTMLLIElement>(null);
  const [focusMore, setFocusMore] = useState(false);
  useEffect(() => {
    if (!focusMore) return;
    firstMore.current?.focus();
    setFocusMore(false);
  }, [focusMore]);
  const [deleting, setDeleting] = useState<OneOffFile | null>(null);

  if (files.data === undefined) {
    return (
      <LoadState failed={files.isError}>
        <Trans>Loading the one-off files…</Trans>
      </LoadState>
    );
  }
  if (files.data.length === 0) return null;
  const shown = all ? files.data : files.data.slice(0, FIRST_ROWS);
  const more = files.data.length - shown.length;
  const deletingName = deleting?.originalName ?? '';
  return (
    <section aria-labelledby="one-off-files" className="flex flex-col">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pb-2">
        <h2 id="one-off-files" className="m-0 font-semibold text-label">
          <Trans>One-off files</Trans>
        </h2>
        <p className="m-0 max-w-prose text-meta text-muted">
          {keepDays > 0
            ? t({
                message: plural(keepDays, {
                  one: 'Printed without a plate or parts. The farm keeps them for # day after the last print.',
                  other:
                    'Printed without a plate or parts. The farm keeps them for # days after the last print.',
                }),
              })
            : t`Printed without a plate or parts. The farm keeps them until you delete them.`}
        </p>
      </div>
      <ul className="m-0 flex list-none flex-col p-0">
        {shown.map((file, at) => (
          <OneOffRow
            key={file.id}
            file={file}
            {...(at === FIRST_ROWS ? { rowRef: firstMore } : {})}
            canPrint={canPrint}
            canConfirm={canConfirm}
            onPrint={() => onPrint(file)}
            onLink={() => onLink(file)}
            onDelete={() => setDeleting(file)}
          />
        ))}
      </ul>
      {more > 0 && (
        <div className="border-rule border-t pt-3">
          <Button
            variant="quiet"
            onPress={() => {
              setAll(true);
              setFocusMore(true);
            }}
          >
            {t({ message: plural(more, { other: 'Show # more' }) })}
          </Button>
        </div>
      )}
      <ConfirmDialog
        title={t`Delete ${deletingName}?`}
        isOpen={deleting !== null}
        onClose={() => setDeleting(null)}
        confirmLabel={t`Delete the file`}
        confirmIcon={TrashCan}
        onConfirm={async () => {
          if (deleting === null) return null;
          const { error } = await api.POST('/api/uploads/{id}/discard', {
            params: { path: { id: deleting.id } },
          });
          if (error !== undefined) return errorMessage(error) ?? t`Could not delete the file.`;
          await queryClient.invalidateQueries({ queryKey: ONE_OFF_KEY });
          return null;
        }}
      >
        <Trans>
          The farm deletes the file. Its prints stay in history, and Repeat no longer offers it.
        </Trans>
      </ConfirmDialog>
    </section>
  );
}
