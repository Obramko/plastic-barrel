import { CheckmarkFilled, CircleDash, Close, InProgress, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { HISTORY_GIVE_UP_MS } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { Section } from '../../ui/Section.tsx';
import { useTimeText } from '../farm/time.ts';
import { PauseChangeCard } from './PauseChange.tsx';
import { PlateTitle } from './PlateTitle.tsx';
import {
  cancelRun,
  PRINT_RUNS_KEY,
  type PrintRun,
  printerRunsQuery,
  resolveRun,
} from './queries.ts';
import { runTarget, TargetLink } from './RunLink.tsx';
import { runThumbnail } from './runPlate.ts';
import { useLineText, useRunReason } from './runText.ts';
import { type UploadReport, uploadRate } from './uploadRate.ts';
import {
  bedReading,
  runTitle,
  startUnderWay,
  useOpenRuns,
  useUploadReports,
} from './useOpenRuns.ts';

/** How long a failed start stays on the Overview after it ended; the history keeps it. */
const FAILED_SHOWN_MS = 60 * 60_000;
const CANCELLABLE: ReadonlySet<string> = new Set(['waiting_for_power', 'uploading', 'preheating']);
const STEP_ORDER = ['uploading', 'waiting_for_power', 'preheating', 'starting'];

type StepMark = 'done' | 'now' | 'later' | 'trouble';

function Step({ mark, title, line }: { mark: StepMark; title: string; line: string | null }) {
  const Icon =
    mark === 'done'
      ? CheckmarkFilled
      : mark === 'now'
        ? InProgress
        : mark === 'trouble'
          ? WarningAlt
          : CircleDash;
  const tone =
    mark === 'done'
      ? 'text-done'
      : mark === 'now'
        ? 'text-busy'
        : mark === 'trouble'
          ? 'text-check'
          : 'text-faint';
  // Four in a row on every width: on a phone the icon stands above the words to leave them room.
  return (
    <li
      aria-current={mark === 'now' ? 'step' : undefined}
      className={`flex min-w-0 flex-col items-start gap-1 rounded-control border p-2 desk:flex-row desk:gap-2 desk:px-3 ${mark === 'now' ? 'border-busy' : 'border-rule'}`}
    >
      <Icon size={16} aria-hidden="true" className={`shrink-0 desk:mt-0.5 ${tone}`} />
      <span className="flex min-w-0 flex-col">
        <span className={`break-words ${mark === 'later' ? 'text-muted' : ''}`}>{title}</span>
        {line !== null && <span className="text-meta text-muted">{line}</span>}
      </span>
    </li>
  );
}

function useMegabytes(): (bytes: number) => string {
  const { i18n } = useLingui();
  return (bytes) =>
    i18n.number(bytes / 1_000_000, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export interface RunCardProps {
  printer: PrinterView;
  run: PrintRun;
  reports: UploadReport[];
}

/** A start under way: four steps, what happens now, and the answers it waits for (D6, decision 8). */
export function RunCard({ printer, run, reports }: RunCardProps) {
  const { t } = useLingui();
  const time = useTimeText();
  const now = useNow();
  const api = useApi();
  const client = useQueryClient();
  const me = useMe().data;
  const megabytes = useMegabytes();
  const lineText = useLineText();
  const canStart = me != null && can(me, 'prints.start');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const printerName = printer.name;
  const position = STEP_ORDER.indexOf(run.state);
  const at = (index: number): StepMark => {
    if (run.state === 'unclear') return index === 3 ? 'trouble' : 'done';
    return index < position ? 'done' : index === position ? 'now' : 'later';
  };

  const sent = reports.at(-1)?.sentBytes ?? run.upload?.sentBytes ?? null;
  const total = run.upload?.totalBytes ?? null;
  const bytes =
    sent === null || total === null ? null : `${megabytes(sent)} / ${megabytes(total)} MB`;
  const rate = total === null ? null : uploadRate(reports, total);
  const speed = rate === null ? null : megabytes(rate.bytesPerS);
  const left = rate === null ? null : Math.max(1, Math.round(rate.leftS));
  const bed = bedReading(printer);
  const bedNow = bed?.now;
  const bedTarget = bed?.target;
  // A no-break space keeps the reading whole in the narrow step of a phone.
  const bedText = bed === null ? null : t`${bedNow}/${bedTarget} °C`;
  const sentAt = run.reachedAt.starting;
  const sentTime = sentAt === undefined ? '' : time.clock(new Date(sentAt), now);
  const who = run.startedByName ?? '';
  const startedAt = time.clock(new Date(run.createdAt), now);
  const plateName = runTitle(run) ?? '';
  const sourceName = printer.power?.sourceName ?? null;
  // A printer that keeps a job history is looked at by the manager; only one without it asks a person.
  const hasHistory = printer.capabilities.includes('job_history');
  // The history has had its time: once the printer is back and the run is still unclear, a person
  // answers what the history could not.
  const unclearSince = run.reachedAt.unclear;
  const givenUp =
    run.state === 'unclear' &&
    printer.snapshot.connection === 'online' &&
    unclearSince !== undefined &&
    now.getTime() - new Date(unclearSince).getTime() >= HISTORY_GIVE_UP_MS;
  const asksPerson = run.state === 'unclear' && (!hasHistory || givenUp);
  const [pictureFailed, setPictureFailed] = useState(false);
  // The plate version's picture, or a one-off file's.
  const picture = pictureFailed ? null : runThumbnail(run);
  const target = runTarget(run);
  const title =
    run.state === 'unclear'
      ? t`We do not know whether ${printerName} started`
      : t`Starting a print`;

  async function act(work: () => Promise<boolean>) {
    setPending(true);
    setFailed(false);
    try {
      if (!(await work())) setFailed(true);
      void client.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  let detail: ReactNode = null;
  if (run.state === 'uploading' && total !== null && sent !== null) {
    detail = (
      <>
        <ProgressBar label={t`File sent`} value={sent / total} size="medium" />
        <p className="m-0 flex flex-wrap justify-between gap-x-4 text-muted text-sm">
          <span>{bytes}</span>
          {rate !== null && <span>{t`${speed} MB/s, about ${left} s left`}</span>}
        </p>
      </>
    );
  } else if (run.state === 'waiting_for_power') {
    detail = (
      <p className="m-0 text-muted text-sm">
        {sourceName === null ? (
          <Trans>{printerName} starts by itself when power is free.</Trans>
        ) : (
          <Trans>
            {sourceName} is busy. {printerName} starts by itself when power is free.
          </Trans>
        )}
      </p>
    );
  } else if (run.state === 'starting') {
    detail = (
      <p className="m-0 text-muted text-sm">
        <Trans>
          Waiting for {printerName} to report the print. From here the print is {printerName}’s;
          stop it on the printer if you must.
        </Trans>
      </p>
    );
  } else if (run.state === 'unclear' && hasHistory) {
    detail = (
      <p className="m-0 text-muted text-sm">
        <Trans>
          The start was sent, then {printerName} stopped answering. The manager looks in{' '}
          {printerName}’s job history when it is back and ends this by itself.
        </Trans>
      </p>
    );
  } else if (run.state === 'unclear') {
    detail = (
      <p className="m-0 text-muted text-sm">
        <Trans>
          The start was sent, then {printerName} stopped answering. Look at the camera: is it
          printing? If {printerName} reports the print, this clears by itself.
        </Trans>
      </p>
    );
  }

  return (
    <Section title={title} aside={t`started by ${who}, ${startedAt}`}>
      <div className="flex min-w-0 flex-col gap-3">
        {/* What is being printed comes first: the picture, the plate, what it makes. */}
        <div className="flex min-w-0 items-start gap-3">
          {picture !== null && (
            // The name beside it is the same link; the picture stays out of the tab order.
            <TargetLink target={target} aria-hidden tabIndex={-1} className="shrink-0">
              <img
                src={picture}
                alt=""
                onError={() => setPictureFailed(true)}
                className="block size-20 shrink-0 rounded-control bg-field object-contain desk:size-24"
              />
            </TargetLink>
          )}
          <div className="flex min-w-0 flex-col gap-0.5">
            <PlateTitle
              name={plateName}
              file={run.path}
              version={run.plate?.versionNumber ?? null}
              target={target}
              className="font-semibold text-label"
            />
            {run.allocation.map((line) => (
              <TargetLink
                key={`${line.partId}-${line.batchId}`}
                target={{ kind: 'part', id: line.partId }}
                className="flex min-h-11 items-center text-muted text-sm"
              >
                {lineText(line)}
              </TargetLink>
            ))}
          </div>
        </div>
        <ol className="m-0 grid list-none grid-cols-4 gap-1.5 p-0 desk:gap-2">
          <Step
            mark={at(0)}
            title={t({ context: 'start step', message: 'File' })}
            line={at(0) === 'done' ? t`on the printer` : null}
          />
          <Step mark={at(1)} title={t({ context: 'start step', message: 'Power' })} line={null} />
          <Step
            mark={at(2)}
            title={t({ context: 'start step', message: 'Bed' })}
            line={at(2) === 'now' ? bedText : null}
          />
          <Step
            mark={at(3)}
            title={t({ context: 'start step', message: 'Start' })}
            line={sentAt === undefined ? null : t`sent at ${sentTime}`}
          />
        </ol>
        {detail}
        {failed && (
          <Alert tone="error">
            <Trans>The manager could not do that. Reload the page and try again.</Trans>
          </Alert>
        )}
        {canStart && CANCELLABLE.has(run.state) && (
          <div>
            <Button
              variant="plain"
              isDisabled={pending}
              onPress={() => void act(() => cancelRun(api, run.id))}
            >
              <Close size={16} aria-hidden="true" />
              <Trans>Cancel the start</Trans>
            </Button>
          </div>
        )}
        {canStart && asksPerson && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="plain"
              isDisabled={pending}
              onPress={() => void act(() => resolveRun(api, run.id, true))}
            >
              <Trans>It is printing</Trans>
            </Button>
            <Button
              variant="plain"
              isDisabled={pending}
              onPress={() => void act(() => resolveRun(api, run.id, false))}
            >
              <Trans>It did not start</Trans>
            </Button>
          </div>
        )}
      </div>
    </Section>
  );
}

/** A start that failed: its reason and what the manager did about it (decision 9). */
function FailedCard({ printer, run }: { printer: PrinterView; run: PrintRun }) {
  const reasonText = useRunReason();
  const printerName = printer.name;
  const reason = reasonText(run.reason ?? '');
  return (
    <Alert tone="error">
      <span className="flex flex-col gap-1">
        <span className="font-medium">
          <Trans>The print did not start</Trans>
        </span>
        <span>{reason}</span>
        <span className="text-muted">
          <Trans>
            The heaters are off and the power slot is free again. No parts count for the batch.
            Print again once {printerName} is ready.
          </Trans>
        </span>
      </span>
    </Alert>
  );
}

/** The card of a start at the top of a printer's Overview. */
export function RunStatus({ printer }: { printer: PrinterView }) {
  const api = useApi();
  const now = useNow();
  const open = useOpenRuns().get(printer.id);
  const reports = useUploadReports();
  const last = useQuery(printerRunsQuery(api, printer.id, 1)).data?.[0];
  if (open !== undefined && open.pauseChange !== null) {
    return <PauseChangeCard printer={printer} run={open} change={open.pauseChange} />;
  }
  if (startUnderWay(open)) {
    return <RunCard printer={printer} run={open} reports={reports[open.id] ?? []} />;
  }
  const endedAt = last?.reachedAt.ended;
  if (
    last !== undefined &&
    open === undefined &&
    last.outcome === 'error' &&
    last.reachedAt.printing === undefined &&
    endedAt !== undefined &&
    now.getTime() - new Date(endedAt).getTime() < FAILED_SHOWN_MS
  ) {
    return <FailedCard printer={printer} run={last} />;
  }
  return null;
}
