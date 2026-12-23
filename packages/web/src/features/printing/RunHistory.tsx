import { ChevronRight, Link as LinkIcon, MisuseOutline, Repeat } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { AskAi } from '../help/AskAi.tsx';
import { ExplainStop } from '../stops/ExplainStop.tsx';
import { BindRunDialog, canBind } from './BindRun.tsx';
import { ChangeRejectsDialog, canChangeRejects } from './ChangeRejectsDialog.tsx';
import { DetailsMark } from './NeedsDetails.tsx';
import { usePassWords } from './PassBars.tsx';
import { PlatePicture } from './PlatePicture.tsx';
import { PrintFlow } from './PrintFlow.tsx';
import { type PrintRun, printerRunsQuery, printRunQuery, runsQuery } from './queries.ts';
import { useReasonName } from './rejectReasons.tsx';
import { usePartNames } from './runParts.ts';
import { runFileName, runFileTitle, runOneOff, runPlate, runThumbnail } from './runPlate.ts';
import { printerWords, useLineText, useRunReason, useRunResult, useRunTime } from './runText.ts';

const SHOWN = 10;

/**
 * Where the parts of a row sit on a printer's History tab, which leads with the plate's picture and
 * offers Repeat. On a phone Repeat stands beside the name, away from the buttons under the row, and
 * the lines below take its width; at the desk it heads the column of buttons. Elsewhere the parts
 * flow in their columns.
 */
const PLACES = {
  list: {
    picture: '',
    name: '',
    result: '',
    lines: '',
    repeat: '',
    // Named, since a part placed by its row alone would take the first column.
    buttons: 'flex flex-col items-stretch gap-2 desk:col-start-4',
  },
  printer: {
    picture: 'col-start-1 row-span-3 row-start-1 desk:row-span-2',
    name: 'col-start-2 row-start-1 desk:row-span-2',
    result:
      'col-start-2 -col-end-1 row-start-2 desk:col-start-3 desk:col-end-auto desk:row-span-2 desk:row-start-1',
    lines:
      'col-start-2 -col-end-1 row-start-3 desk:col-start-4 desk:col-end-auto desk:row-span-2 desk:row-start-1',
    repeat: 'col-start-3 row-start-1 desk:col-start-5',
    buttons:
      'col-span-full row-start-4 mt-1.5 flex flex-col gap-2 desk:col-span-1 desk:col-start-5 desk:mt-0',
  },
};

/** The columns of a row: by whether it is on a printer's page, has Repeat and has buttons. */
function rowColumns(onPrinter: boolean, repeat: boolean, buttons: boolean): string {
  if (!onPrinter) {
    return buttons
      ? 'gap-x-4 desk:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)_13.5rem]'
      : 'gap-x-4 desk:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)]';
  }
  const phone = repeat
    ? 'grid-cols-[3.5rem_minmax(0,1fr)_auto]'
    : 'grid-cols-[3.5rem_minmax(0,1fr)]';
  const desk = buttons
    ? 'desk:grid-cols-[3.5rem_minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)_13.5rem]'
    : 'desk:grid-cols-[3.5rem_minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)]';
  return `gap-x-3 desk:gap-x-4 desk:gap-y-2 ${phone} ${desk}`;
}

/**
 * One run in a list. `orderId` keeps to what the run gives that order; `showPrinter` names the
 * printer; `onPrinter` is a printer's History tab, with the plate's picture and Repeat; `marked` is
 * the run the page was opened at.
 */
function RunRow({
  run,
  orderId,
  showPrinter,
  onPrinter,
  marked,
}: {
  run: PrintRun;
  orderId?: string;
  showPrinter: boolean;
  onPrinter: boolean;
  marked: boolean;
}) {
  const { t } = useLingui();
  const reasonText = useRunReason();
  const lineText = useLineText();
  const result = useRunResult();
  const runTime = useRunTime();
  const partName = usePartNames(run);
  const why = useReasonName(run.rejectReasonId ?? null);
  const passWords = usePassWords();
  const me = useMe().data;
  const decide = me != null && can(me, 'prints.reject');
  const canStart = me != null && can(me, 'prints.start');
  const [changing, setChanging] = useState(false);
  const [binding, setBinding] = useState(false);
  const [repeating, setRepeating] = useState(false);
  const name = runFileName(run);
  const title = runFileTitle(run);
  const plateName = run.plate?.name ?? '';
  const versionNumber = run.plate?.versionNumber ?? 0;
  const when = runTime(run);
  const who = run.startedByName;
  const printerName = run.printerName;
  const lines = run.allocation.filter((line) => orderId === undefined || line.orderId === orderId);
  // What the run rejected, in the parts it made: the numbers a person with no permission reads.
  const rejected = Object.entries(run.rejects).filter(([, count]) => count > 0);
  const what =
    run.plate === null ? t`${title}, no plate` : t`${plateName}, version ${versionNumber}`;
  const target = runPlate(run);
  const oneOff = runOneOff(run);
  const { printerId } = run;
  const repeat =
    onPrinter && canStart && (target !== null || oneOff !== null) && printerId !== null;
  const binds = decide && canBind(run);
  const changes = decide && canChangeRejects(run);
  const places = onPrinter ? PLACES.printer : PLACES.list;
  // A column of buttons on a computer for anyone who may press one, so the rows line up.
  const buttonColumn = decide || (onPrinter && canStart);
  const intoView = useCallback((row: HTMLLIElement | null) => {
    row?.scrollIntoView?.({ block: 'center' });
  }, []);
  return (
    <li
      {...(marked ? { ref: intoView, 'aria-current': 'true' as const } : {})}
      className={`grid gap-y-0.5 border-rule border-t py-2 first:border-t-0 aria-[current=true]:bg-brass-tint ${rowColumns(onPrinter, repeat, buttonColumn)}`}
    >
      {onPrinter && (
        <PlatePicture url={runThumbnail(run)} className={`size-14 ${places.picture}`} />
      )}
      <span className={`flex min-w-0 flex-col ${places.name}`}>
        <span className="[overflow-wrap:anywhere] font-medium">
          {showPrinter ? run.printerName : what}
        </span>
        {showPrinter && <span className="[overflow-wrap:anywhere] text-sm">{what}</span>}
        <span className="text-muted text-sm">{who === null ? when : t`${when}, ${who}`}</span>
        {run.loop !== null && (
          <span className="inline-flex items-center gap-1 text-muted text-sm">
            <Repeat size={16} aria-hidden="true" />
            {passWords({ number: run.loop.pass, planned: null })}
          </span>
        )}
      </span>
      <span className={`flex min-w-0 flex-col ${places.result}`}>
        <span>{result(run)}</span>
        {run.reason !== null && run.outcome !== 'complete' && (
          <span className="text-muted text-sm">{reasonText(run.reason)}</span>
        )}
        <span className="flex flex-wrap gap-2 pt-1 empty:hidden">
          {run.stopCause !== null && (
            <ExplainStop subject={{ type: 'run', id: run.id }} printerName={printerName} />
          )}
          {onPrinter && (
            <AskAi
              subject={{ type: 'print_run', id: run.id }}
              title={t`About the print ${name}`}
              message={printerWords(run)}
              quiet
              className="-ml-4"
            />
          )}
        </span>
        <DetailsMark run={run} />
      </span>
      <span className={`flex min-w-0 flex-col text-muted text-sm ${places.lines}`}>
        {lines.map((line) => (
          <span key={`${line.partId}-${line.orderId}`}>{lineText(line)}</span>
        ))}
        {run.allocation.length === 0 && run.plate === null && (
          <span>
            <Trans>no parts</Trans>
          </span>
        )}
        {rejected.map(([partId, count]) => {
          const part = partName(partId);
          return (
            <StatusMark
              key={partId}
              icon={MisuseOutline}
              tone="text-err"
              truncate={false}
              label={t`${part}: ${count} rejected`}
            />
          );
        })}
        {rejected.length > 0 && why !== null && <span>{why}</span>}
        {(run.outcome === 'cancelled' || run.outcome === 'error') && (
          <span>
            <Trans>nothing to enter</Trans>
          </span>
        )}
      </span>
      {repeat && (
        <span className={`flex items-start ${places.repeat}`}>
          <Button
            className="desk:w-full"
            aria-label={t`Repeat ${what}, ${when}`}
            onPress={() => setRepeating(true)}
          >
            <Repeat size={16} aria-hidden="true" />
            <Trans>Repeat</Trans>
          </Button>
        </span>
      )}
      {(binds || changes) && (
        <span className={`${places.buttons} ${repeat ? 'desk:row-start-2' : 'desk:row-start-1'}`}>
          {binds && (
            <Button
              className="w-full"
              aria-label={t`Bind to a plate: ${name}, ${when}`}
              onPress={() => setBinding(true)}
            >
              <LinkIcon size={16} aria-hidden="true" />
              <Trans>Bind to a plate</Trans>
            </Button>
          )}
          {changes && (
            <Button
              className="w-full"
              aria-label={
                run.details === 'needs_details'
                  ? t`Enter rejects of ${printerName}, ${when}`
                  : run.details === 'check_rejects'
                    ? t`Check rejects of ${printerName}, ${when}`
                    : t`Rejects of ${printerName}, ${when}`
              }
              onPress={() => setChanging(true)}
            >
              {run.details === 'needs_details'
                ? t`Enter rejects`
                : run.details === 'check_rejects'
                  ? t`Check rejects`
                  : t`Rejects`}
            </Button>
          )}
        </span>
      )}
      {changing && <ChangeRejectsDialog run={run} onClose={() => setChanging(false)} />}
      {binding && <BindRunDialog run={run} onClose={() => setBinding(false)} />}
      {repeating && printerId !== null && (target !== null || oneOff !== null) && (
        <PrintFlow
          printerId={printerId}
          {...(target !== null ? { startWithPlate: target } : {})}
          {...(oneOff !== null ? { startWithUpload: oneOff } : {})}
          onClose={() => setRepeating(false)}
        />
      )}
    </li>
  );
}

export function RunRows({
  runs,
  orderId,
  showPrinter = false,
  onPrinter = false,
  marked,
}: {
  runs: PrintRun[];
  orderId?: string;
  showPrinter?: boolean;
  onPrinter?: boolean;
  marked?: string | undefined;
}) {
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {runs.map((run) => (
        <RunRow
          key={run.id}
          run={run}
          showPrinter={showPrinter}
          onPrinter={onPrinter}
          marked={run.id === marked}
          {...(orderId === undefined ? {} : { orderId })}
        />
      ))}
    </ul>
  );
}

/**
 * "Prints from the manager": the printer's last runs (decision 9), each with Repeat. `at` is the run
 * to open at: it is marked, and stands after the last ones when it is older.
 */
export function RunHistory({ printerId, at }: { printerId: string; at?: string }) {
  const { t } = useLingui();
  const api = useApi();
  const last = useQuery(printerRunsQuery(api, printerId, SHOWN)).data;
  const older = at !== undefined && last !== undefined && !last.some((run) => run.id === at);
  const asked = useQuery({ ...printRunQuery(api, at ?? ''), enabled: older }).data;
  const runs = [...(last ?? []), ...(older && asked !== undefined ? [asked] : [])];
  if (runs.length === 0) return null;
  return (
    <Section title={t`Prints from the manager`}>
      <RunRows runs={runs} onPrinter marked={at} />
    </Section>
  );
}

/**
 * The prints of an order on its page (screen M14): the runs whose lines name it, open while the
 * order is live, folded into one line once it is not.
 */
export function OrderRuns({ orderId, folded }: { orderId: string; folded: boolean }) {
  const { t } = useLingui();
  const api = useApi();
  const runs = useQuery(runsQuery(api, { orderId })).data ?? [];
  const [open, setOpen] = useState(!folded);
  if (runs.length === 0) return null;
  const count = runs.length;
  return (
    <Section title={t`Prints`}>
      {open ? (
        <RunRows runs={runs} orderId={orderId} showPrinter />
      ) : (
        <Button variant="quiet" className="self-start" onPress={() => setOpen(true)}>
          <ChevronRight size={16} aria-hidden="true" />
          {t({
            message: plural(count, {
              one: '# print for this order',
              other: '# prints for this order',
            }),
          })}
        </Button>
      )}
    </Section>
  );
}

/** Where a plate printed, its versions together (screen M14). */
export function PlateRuns({ plateId }: { plateId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const runs = useQuery(runsQuery(api, { plateId })).data ?? [];
  if (runs.length === 0) return null;
  return (
    <Section title={t`Prints`}>
      <RunRows runs={runs} showPrinter />
    </Section>
  );
}
