import {
  CheckmarkFilled,
  CircleDash,
  Close,
  Hourglass,
  InProgress,
  Renew,
  Time,
  Upload,
  WarningAltFilled,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useOutOfServiceLook, usePrinterLook } from '../farm/states.tsx';
import { useTimeText } from '../farm/time.ts';
import { usePlaceLine } from '../farm/usePlaceLine.ts';
import { uploadRate } from '../printing/uploadRate.ts';
import { useRunStep } from '../printing/useOpenRuns.ts';
import { Chip, TH } from '../production/bits.tsx';
import { DistributeDialog } from './DistributeDialog.tsx';
import {
  DISTRIBUTION_KEY,
  type Distribution,
  type DistributionTarget,
  type PrinterWithFiles,
  printersWithFilesQuery,
  type Receiving,
  useReceiving,
} from './distribution.ts';
import { CurrentVersionCard, useSize } from './VersionFiles.tsx';

/** How many printers the list shows before it folds. */
const FOLD_AT = 8;

const UNFINISHED: ReadonlySet<string> = new Set(['waiting', 'sending', 'retry']);
const CELL =
  'block px-1 py-1 align-middle desk:table-cell desk:h-14 desk:border-rule desk:px-3 desk:py-2.5';

/** "7.7 / 12.4 MB, 1.1 MB/s, about 4 s left", or without the speed while it is not known. */
export function useProgressLine(): (
  sentBytes: number,
  totalBytes: number,
  bytesPerS: number | null,
) => string {
  const { t, i18n } = useLingui();
  const size = useSize();
  return (sentBytes, totalBytes, bytesPerS) => {
    const sent = size(sentBytes);
    const total = size(totalBytes);
    if (bytesPerS === null || bytesPerS <= 0) return t`${sent} / ${total}`;
    const speed = i18n.number(bytesPerS / 1_000_000, { maximumFractionDigits: 1 });
    const left = Math.max(1, Math.round((totalBytes - sentBytes) / bytesPerS));
    return t`${sent} / ${total}, ${speed} MB/s, about ${left} s left`;
  };
}

/** What a failed folder says. */
function useProblemText(): (problem: string | null) => string {
  const { t } = useLingui();
  return (problem) => {
    if (problem === 'checksum') return t`The file arrived damaged, twice`;
    if (problem === 'in_use') return t`The printer has this file in use`;
    if (problem === 'file_missing') return t`The farm no longer has this file`;
    if (problem === 'file_damaged') return t`The stored file is damaged; upload it again`;
    return t`The printer stopped answering, twice`;
  };
}

/** The cell of the current version: where the file is on its way to this printer, or that it is there. */
function VersionCell({
  printer,
  view,
  versionId,
  target,
  receiving,
  sizeBytes,
  now,
}: {
  printer: PrinterWithFiles;
  view: PrinterView | undefined;
  versionId: string | undefined;
  target: DistributionTarget | undefined;
  receiving: Receiving | undefined;
  sizeBytes: number;
  now: Date;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const time = useTimeText();
  const size = useSize();
  const line = useProgressLine();
  const problem = useProblemText();
  const held = printer.holds.find((candidate) => candidate.versionId === versionId);
  const name = printer.name;
  if (held !== undefined) {
    if (held.adopted) {
      return (
        <span className="flex min-w-0 flex-col gap-0.5">
          <StatusMark
            icon={CheckmarkFilled}
            tone="text-done"
            label={t`Here: taken from this printer`}
          />
          <span className="mono break-all text-meta text-muted">{held.path}</span>
        </span>
      );
    }
    const since = dates.format(new Date(held.since), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    return <StatusMark icon={CheckmarkFilled} tone="text-done" label={t`Here since ${since}`} />;
  }
  if (target?.state === 'sending') {
    const progress = receiving ?? {
      sentBytes: target.sentBytes,
      totalBytes: target.totalBytes || sizeBytes,
      reports: [],
    };
    return (
      <span className="flex min-w-0 flex-col gap-1.5">
        <ProgressBar
          label={t`Sending to ${name}`}
          value={progress.totalBytes === 0 ? 0 : progress.sentBytes / progress.totalBytes}
        />
        <span className="text-meta">
          {line(
            progress.sentBytes,
            progress.totalBytes,
            uploadRate(progress.reports, progress.totalBytes)?.bytesPerS ?? null,
          )}
        </span>
      </span>
    );
  }
  if (target?.state === 'waiting') {
    if (target.waitingFor === 'turn') {
      return <StatusMark icon={Hourglass} tone="text-muted" label={t`In line`} />;
    }
    if (target.waitingFor === 'online') {
      return <StatusMark icon={Time} tone="text-pause" label={t`When it is back online`} />;
    }
    const end = view?.endsAt == null ? null : time.clock(new Date(view.endsAt), now);
    return (
      <StatusMark
        icon={Time}
        tone="text-pause"
        label={end === null ? t`After its print` : t`After its print, about ${end}`}
      />
    );
  }
  if (target?.state === 'retry' && target.retryAt !== null) {
    const at = time.clock(new Date(target.retryAt), now);
    return (
      <StatusMark icon={Renew} tone="text-pause" label={t`Broke off, trying again at ${at}`} />
    );
  }
  if (target?.state === 'failed') {
    return <StatusMark icon={WarningAltFilled} tone="text-err" label={problem(target.problem)} />;
  }
  const free = printer.freeBytes;
  if (free !== null && free < sizeBytes) {
    const left = size(free);
    return (
      <span className="flex min-w-0 flex-col gap-0.5">
        <StatusMark icon={CircleDash} tone="text-muted" label={t`Not here yet`} />
        <span className="text-check text-meta">{t`Only ${left} free`}</span>
      </span>
    );
  }
  return <StatusMark icon={CircleDash} tone="text-muted" label={t`Not here yet`} />;
}

/**
 * What a printer does now, as the farm says it: a start under way by its step ("Heating the bed
 * 48/60 °C"), since the printer itself still looks idle or merely warm then.
 */
function NowCell({ view, now }: { view: PrinterView | undefined; now: Date }) {
  const look = usePrinterLook();
  const runStep = useRunStep();
  const broken = useOutOfServiceLook();
  if (view === undefined) return null;
  const shown = view.mode === 'out_of_service' ? broken : (runStep(view) ?? look(view, now));
  return <StatusMark icon={shown.icon} tone={shown.tone} label={shown.label} />;
}

/** The strip above the list: what the distribution is doing and what can be done about it. */
function Strip({
  distribution,
  number,
  canDistribute,
  nameOf,
}: {
  distribution: Distribution;
  number: number;
  canDistribute: boolean;
  nameOf: (printerId: string) => string;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const dates = useDates();
  const [problem, setProblem] = useState<string | null>(null);
  const { id, targets, startedBy } = distribution;
  const count = (states: string[]) =>
    targets.filter((target) => states.includes(target.state)).length;
  const sending = count(['sending']);
  const inLine = targets.filter(
    (target) => target.state === 'waiting' && target.waitingFor === 'turn',
  ).length;
  const retrying = count(['retry']);
  const later = count(['waiting']) - inLine;
  const done = count(['done']);
  const failed = targets.filter((target) => target.state === 'failed');
  const unfinished = targets.filter((target) => UNFINISHED.has(target.state)).length;
  const total = unfinished + done + failed.length;

  async function act(path: 'cancel' | 'retry', body: { printerId?: string }) {
    setProblem(null);
    const { error } = await api.POST(`/api/distributions/{id}/${path}`, {
      params: { path: { id } },
      body,
    });
    if (error !== undefined) setProblem(errorMessage(error) ?? t`Could not do that.`);
    await queryClient.invalidateQueries({ queryKey: DISTRIBUTION_KEY });
  }

  const parts = [
    sending > 0 ? t`${sending} sending` : null,
    inLine > 0 ? t`${inLine} in line` : null,
    retrying > 0 ? t`${retrying} tries again` : null,
    later > 0 ? t`${later} get it later` : null,
    done > 0 && (failed.length > 0 || sending + inLine + retrying === 0) ? t`${done} got it` : null,
  ].flatMap((part) => (part === null ? [] : [part]));
  const startedAt = dates.format(new Date(distribution.startedAt), {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const started = startedBy === null ? null : t`Started by ${startedBy} at ${startedAt}.`;
  const summary = `${parts.join(', ')}.${started === null ? '' : ` ${started}`}`;

  const oneFailed = failed.length === 1 ? failed[0] : undefined;
  const failedName = oneFailed === undefined ? '' : nameOf(oneFailed.printerId);
  const failedCount = failed.length;
  const title =
    oneFailed !== undefined
      ? t`${failedName} did not get version ${number}`
      : failed.length > 1
        ? t({
            message: plural(failedCount, {
              one: `# printer did not get version ${number}`,
              other: `# printers did not get version ${number}`,
            }),
          })
        : sending + inLine + retrying > 0
          ? t({
              message: plural(total, {
                one: `Sending version ${number} to # printer`,
                other: `Sending version ${number} to # printers`,
              }),
            })
          : t({
              message: plural(done, {
                one: `Version ${number} is on # printer`,
                other: `Version ${number} is on # printers`,
              }),
            });
  const tone =
    failed.length > 0 ? 'text-err' : sending + inLine + retrying > 0 ? 'text-busy' : 'text-pause';
  const Icon =
    failed.length > 0 ? WarningAltFilled : sending + inLine + retrying > 0 ? InProgress : Time;

  return (
    <div
      aria-live="polite"
      className={`surface flex flex-wrap items-center gap-x-4 gap-y-2 rounded-surface px-4 py-3 ${
        failed.length > 0 ? 'border-err' : ''
      }`}
    >
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
        <h3 className={`m-0 flex items-center gap-2 font-semibold text-label ${tone}`}>
          <Icon size={20} aria-hidden="true" className="shrink-0" />
          {title}
        </h3>
        <span className="text-muted">{summary}</span>
        {problem !== null && <Alert tone="error">{problem}</Alert>}
      </div>
      {canDistribute && (
        <span className="flex flex-wrap items-center gap-2">
          <Button variant="quiet" onPress={() => act('cancel', {})}>
            <Trans>Cancel the rest</Trans>
          </Button>
          {failed.length > 0 && (
            <Button
              variant="brass"
              onPress={() =>
                act('retry', oneFailed === undefined ? {} : { printerId: oneFailed.printerId })
              }
            >
              <Renew size={16} aria-hidden="true" />
              {oneFailed === undefined ? t`Try again` : t`Try ${failedName} again`}
            </Button>
          )}
        </span>
      )}
    </div>
  );
}

/**
 * The current version's card and, under it, which printers of the profile hold which version (screen
 * M15): the list, what is on its way and "Distribute to printers…". The list stays for a person who
 * may not send.
 */
export function PlateOnPrinters({
  plate,
  version,
  isCurrent,
}: {
  plate: { id: string; name: string };
  /** The current version, else the newest when none can print. */
  version: { id: string; number: number };
  isCurrent: boolean;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const headingId = useId();
  const now = useNow();
  const me = useMe().data;
  const canDistribute = me != null && can(me, 'files.distribute');
  const overview = useQuery(printersWithFilesQuery(api, plate.id)).data;
  const views = useQuery(printersQuery(api)).data ?? [];
  const placeOf = usePlaceLine();
  const receiving = useReceiving();
  const [choosing, setChoosing] = useState(false);
  const [unfolded, setUnfolded] = useState(false);

  const printers = overview?.printers ?? [];
  const total = printers.length;
  const versionId = overview?.current?.versionId;
  const distribution = overview?.distribution ?? null;
  const targets = distribution?.targets ?? [];
  const targetOf = (printer: PrinterWithFiles) =>
    targets.find((target) => target.printerId === printer.folderOwnerId);
  const holding = printers.filter((printer) =>
    printer.holds.some((held) => held.versionId === versionId),
  );
  const have = holding.length;
  const everywhere = total > 0 && have === total;
  const busy = (printer: PrinterWithFiles) => {
    const state = targetOf(printer)?.state;
    return state !== undefined && (UNFINISHED.has(state) || state === 'failed');
  };
  const folded = !unfolded && total > FOLD_AT;
  const shown = folded
    ? [...printers.filter(busy), ...printers.filter((printer) => !busy(printer))].slice(0, FOLD_AT)
    : printers;
  const hidden = total - shown.length;

  async function stop(printer: PrinterWithFiles) {
    if (distribution === null) return;
    await api.POST('/api/distributions/{id}/cancel', {
      params: { path: { id: distribution.id } },
      body: { printerId: printer.id },
    });
    await queryClient.invalidateQueries({ queryKey: DISTRIBUTION_KEY });
  }

  const isOn =
    overview === undefined || total === 0
      ? null
      : everywhere
        ? t({ message: plural(total, { one: 'On # printer', other: 'On all # printers' }) })
        : t({
            message: plural(total, {
              one: `${have} of # printer`,
              other: `${have} of # printers`,
            }),
          });
  const action =
    canDistribute && overview?.current != null && total > 0 && !everywhere ? (
      <Button variant="brass" onPress={() => setChoosing(true)}>
        <Upload size={16} aria-hidden="true" />
        <Trans>Distribute to printers…</Trans>
      </Button>
    ) : null;

  return (
    <>
      <CurrentVersionCard
        plateName={plate.name}
        version={version}
        isCurrent={isCurrent}
        isOn={isOn}
        action={action}
      />
      <section id="on-printers" aria-labelledby={headingId} className="flex flex-col gap-3">
        <h2 id={headingId} className="m-0 font-semibold text-label">
          <Trans>On printers</Trans>
        </h2>
        {distribution !== null && (
          <Strip
            distribution={distribution}
            number={version.number}
            canDistribute={canDistribute}
            nameOf={(id) => printers.find((printer) => printer.folderOwnerId === id)?.name ?? ''}
          />
        )}
        {overview !== undefined && total === 0 ? (
          <p className="m-0 text-muted">
            <Trans>No printer has this plate’s profile yet.</Trans>{' '}
            <Link to="/farm/edit" className="text-brass-hi">
              <Trans>Add a printer</Trans>
            </Link>
          </p>
        ) : (
          <table aria-labelledby={headingId} className="block w-full border-collapse desk:table">
            <thead className="hidden desk:table-header-group">
              <tr>
                <th className={TH}>
                  <Trans>Printer</Trans>
                </th>
                <th className={TH}>
                  <Trans>Now</Trans>
                </th>
                <th className={TH}>{t`Version ${version.number}`}</th>
                <th className={TH}>
                  <Trans>Older versions</Trans>
                </th>
                <th className={TH}>
                  <span className="sr-only">
                    <Trans>Stop</Trans>
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="block border-rule border-t desk:table-row-group desk:border-t-0">
              {shown.map((printer) => {
                const target = targetOf(printer);
                const view = views.find((candidate) => candidate.id === printer.id);
                const older = printer.holds.filter((held) => held.versionId !== versionId);
                const folderIds = printers
                  .filter((other) => other.folderOwnerId === printer.folderOwnerId)
                  .map((other) => other.id);
                const going = folderIds.flatMap((id) => receiving[id] ?? []);
                const name = printer.name;
                return (
                  <tr
                    key={printer.id}
                    className="relative block border-rule border-b py-2 desk:table-row desk:border-b-0 desk:py-0 [&:not(:last-child)>*]:desk:border-b"
                  >
                    <th scope="row" className={`${CELL} text-left font-semibold`}>
                      <span className="flex flex-wrap gap-x-2">
                        <span>{name}</span>
                        {placeOf(view?.place) !== null && (
                          <span className="font-normal text-muted">{placeOf(view?.place)}</span>
                        )}
                      </span>
                    </th>
                    <td className={CELL}>
                      <NowCell view={view} now={now} />
                    </td>
                    <td className={CELL}>
                      <VersionCell
                        printer={printer}
                        view={view}
                        versionId={versionId}
                        target={target}
                        receiving={going[0]}
                        sizeBytes={overview?.current?.sizeBytes ?? 0}
                        now={now}
                      />
                    </td>
                    <td className={CELL}>
                      {older.length === 0 ? (
                        <span className="text-faint desk:inline hidden">—</span>
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {older.map((held) => (
                            <Chip key={held.versionId}>{t`version ${held.number}`}</Chip>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="absolute top-1 right-0 desk:static desk:table-cell desk:border-rule desk:px-1 desk:py-1 desk:text-right">
                      {canDistribute &&
                        target !== undefined &&
                        UNFINISHED.has(target.state) &&
                        folderIds[0] === printer.id && (
                          <Button
                            variant="quiet"
                            size="icon"
                            aria-label={t`Do not send to ${name}`}
                            onPress={() => stop(printer)}
                          >
                            <Close size={16} aria-hidden="true" />
                          </Button>
                        )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {folded && (
          <Button variant="quiet" className="self-start" onPress={() => setUnfolded(true)}>
            {t({
              message: plural(hidden, {
                one: 'Show # more printer',
                other: 'Show # more printers',
              }),
            })}
          </Button>
        )}
      </section>
      {choosing && overview !== undefined && (
        <DistributeDialog
          plateId={plate.id}
          plateName={plate.name}
          overview={overview}
          now={now}
          onClose={() => setChoosing(false)}
        />
      )}
    </>
  );
}
