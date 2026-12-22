import { CheckmarkOutline, MisuseOutline, WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import { Radio, RadioGroup } from 'react-aria-components';
import { ApiError, type PrinterView, retryQuery, useApi } from '../../app/api.ts';
import { profilesQuery } from '../../app/models.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { usePlaceLine } from '../farm/usePlaceLine.ts';
import { currentVersion } from '../production/currentVersion.ts';
import type { Plate } from '../production/queries.ts';
import { PlatesIntoQueue } from '../queues/PlatesIntoQueue.tsx';
import { useSpoolTitle } from '../spools/spoolTitle.ts';
import { PrintFlow } from './PrintFlow.tsx';
import {
  type BedOverrun,
  type PlatePrinter,
  PRINT_RUNS_KEY,
  PRINT_START_KEY,
  platePrintersQuery,
  startPreviewQuery,
  startPrint,
} from './queries.ts';
import { useRefusalText } from './refusals.ts';
import type { OneOffTarget } from './StartDialog.tsx';

/** A plate a person may print, with the version a start would use. */
export interface PlateChoice {
  plateId: string;
  versionId: string;
  /** The printer profile the plate was sliced for; each profile chooses its own plate. */
  profileId: string;
  /** The plate as the field lists it, such as its name and what one print gives. */
  label: string;
}

/** The version a new start of the plate uses: its current one, or none. */
export function versionToPrint(plate: Plate) {
  return currentVersion(plate);
}

/** What became of a ticked printer once Start was pressed. */
type Outcome =
  | { kind: 'starting' }
  | { kind: 'started' }
  | { kind: 'refused'; code: string; overrun: BedOverrun }
  /** Not started: the spool does not match the file, which only the start dialog can settle. */
  | { kind: 'held' };

/** Spool warnings a start without its dialog does not go past (M2b spec 5.5). */
const HOLDING_WARNINGS = new Set(['not_linked', 'colour_refused']);

function Status({ tone, icon, children }: { tone: string; icon: ReactNode; children: ReactNode }) {
  return (
    <span className={`flex items-start gap-1.5 text-meta ${tone}`}>
      {icon}
      <span className="min-w-0 text-text">{children}</span>
    </span>
  );
}

const isReady = (entry: PlatePrinter) => entry.refusals.length === 0 && entry.hurdles.length === 0;

/**
 * A printer's name, its place and one line: why it cannot start, what a person settles first, or
 * `ready` with its filament when nothing stands in the way.
 */
function PrinterLabel({
  entry,
  view,
  ready,
  withFilament = true,
}: {
  entry: PlatePrinter;
  view: PrinterView | undefined;
  ready: string;
  /** Adds the loaded filament to `ready`. */
  withFilament?: boolean;
}) {
  const { t } = useLingui();
  const refusalText = useRefusalText(entry.name);
  const place = usePlaceLine()(view?.place);
  const spoolTitle = useSpoolTitle();
  const filament = withFilament && view?.spool != null ? spoolTitle(view.spool) : null;
  const hurdles: Record<string, string> = {
    needs_check: t`Needs a check`,
    not_cleared: t`The plate is not cleared`,
    restart_waiting: t`Restarts after the print`,
    filament_change_open: t`Its filament is being changed`,
    no_filament: t`No filament`,
  };
  const line =
    entry.refusals.length > 0
      ? refusalText(entry.refusals[0] ?? '', entry.bedOverrun)
      : entry.hurdles.length > 0
        ? entry.hurdles.map((hurdle) => hurdles[hurdle] ?? hurdle).join(', ')
        : filament === null
          ? ready
          : `${ready}, ${filament}`;
  return (
    <span className="flex min-w-0 flex-col gap-0.5 break-words">
      <span className="flex flex-wrap gap-x-2">
        <span className="font-medium">{entry.name}</span>
        {place !== null && <span className="text-muted">{place}</span>}
      </span>
      <span className="text-meta text-muted">{line}</span>
    </span>
  );
}

function PrinterRow({
  entry,
  view,
  ticked,
  canTick,
  onTick,
  outcome,
  onByHand,
}: {
  entry: PlatePrinter;
  view: PrinterView | undefined;
  ticked: boolean;
  canTick: boolean;
  onTick: (ticked: boolean) => void;
  outcome: Outcome | undefined;
  onByHand: () => void;
}) {
  const { t } = useLingui();
  const refusalText = useRefusalText(entry.name);
  const file = entry.onPrinter ? t`The file is on the printer` : t`Gets the file at the start`;
  const name = entry.name;
  return (
    <li className={`flex flex-col rounded-control px-2 ${ticked ? 'bg-brass-tint' : ''}`}>
      <Checkbox
        isSelected={ticked}
        isDisabled={!isReady(entry) || !canTick}
        onChange={onTick}
        className="min-w-0 py-1"
      >
        <PrinterLabel entry={entry} view={view} ready={file} />
      </Checkbox>
      {outcome !== undefined && (
        <div className="flex flex-wrap items-center gap-x-2 pb-2 pl-7">
          {outcome.kind === 'starting' && (
            <span role="status" className="text-meta text-muted">
              <Trans>Starting…</Trans>
            </span>
          )}
          {outcome.kind === 'started' && (
            <Status
              tone="text-done"
              icon={<CheckmarkOutline size={14} aria-hidden="true" className="mt-px shrink-0" />}
            >
              <Trans>Print started</Trans>
            </Status>
          )}
          {outcome.kind === 'refused' && (
            <Status
              tone="text-err"
              icon={<MisuseOutline size={14} aria-hidden="true" className="mt-px shrink-0" />}
            >
              {refusalText(outcome.code, outcome.overrun)}
            </Status>
          )}
          {outcome.kind === 'held' && (
            <>
              <Status
                tone="text-check"
                icon={<WarningAlt size={14} aria-hidden="true" className="mt-px shrink-0" />}
              >
                <Trans>Not started: the spool does not match the file.</Trans>
              </Status>
              <Button variant="quiet" aria-label={t`Start ${name} by hand`} onPress={onByHand}>
                <Trans>Start by hand</Trans>
              </Button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

/** One printer profile: its plate and its printers, those that can print it first. */
function ProfileSection({
  name,
  plates,
  plate,
  plateFixed,
  onPlate,
  ticked,
  canTick,
  onTick,
  outcomes,
  onByHand,
}: {
  name: string;
  plates: readonly PlateChoice[];
  plate: PlateChoice;
  plateFixed: boolean;
  onPlate: (plateId: string) => void;
  ticked: ReadonlySet<string>;
  canTick: boolean;
  onTick: (printerIds: string[], ticked: boolean) => void;
  outcomes: Readonly<Record<string, Outcome>>;
  onByHand: (printerId: string) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const headingId = useId();
  const views = useQuery(printersQuery(api)).data ?? [];
  const printers = useQuery(platePrintersQuery(api, plate.plateId));
  const list = (printers.data?.printers ?? []).filter(
    (entry) => !entry.refusals.includes('other_profile'),
  );
  const ready = list
    .filter((entry) => entry.refusals.length === 0 && entry.hurdles.length === 0)
    .map((entry) => entry.id);
  const allTicked = ready.length > 0 && ready.every((id) => ticked.has(id));
  return (
    <fieldset aria-labelledby={headingId} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-2">
        <h3 id={headingId} className="m-0 font-semibold">
          {name}
        </h3>
        {canTick && ready.length > 0 && (
          <Button variant="quiet" onPress={() => onTick(ready, !allTicked)}>
            {allTicked ? <Trans>Clear all</Trans> : <Trans>Select all</Trans>}
          </Button>
        )}
      </div>
      {!plateFixed &&
        (plates.length > 1 && canTick ? (
          <Select
            label={t`Plate`}
            layout="stacked"
            labelSize="small"
            value={plate.plateId}
            onChange={onPlate}
            options={plates.map((entry) => ({ id: entry.plateId, label: entry.label }))}
          />
        ) : (
          <p className="m-0 break-words text-muted">{plate.label}</p>
        ))}
      {printers.data === undefined ? (
        <p role={printers.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {printers.isError ? (
            <Trans>Could not load the printers.</Trans>
          ) : (
            <Trans>Loading the printers…</Trans>
          )}
        </p>
      ) : list.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No printer has this plate’s profile.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {list.map((entry) => (
            <PrinterRow
              key={entry.id}
              entry={entry}
              view={views.find((view) => view.id === entry.id)}
              ticked={ticked.has(entry.id)}
              canTick={canTick}
              onTick={(on) => onTick([entry.id], on)}
              outcome={outcomes[entry.id]}
              onByHand={() => onByHand(entry.id)}
            />
          ))}
        </ul>
      )}
    </fieldset>
  );
}

export interface PlatesChooserProps {
  title: string;
  /** The plates to choose from, in the order the fields list them. */
  plates: readonly PlateChoice[];
  /** The plate chosen first in its profile; the first of the profile's plates without it. */
  plateId?: string | undefined;
  /** Hides the plate field, for a chooser that only ever prints one plate. */
  plateFixed?: boolean;
  /** Shown above the choice, such as why there is no plate to choose. */
  notice?: ReactNode;
  onClose: () => void;
}

/** A one-off file to print, with the printer profile whose printers may take it. */
export interface OneOffChoice extends OneOffTarget {
  /** Null for a file that came for no profile: no printer is offered. */
  profileId: string | null;
  /** The profile's name, as the file's list gives it; null with no profile. */
  profileName: string | null;
}

export interface OneOffChooserProps {
  title: string;
  /** Prints this one-off file instead of a plate (plain printing 4.2). */
  upload: OneOffChoice;
  notice?: ReactNode;
  onClose: () => void;
}

export type PrinterChooserProps = PlatesChooserProps | OneOffChooserProps;

/**
 * Starts a plate on several printers at once (M2b spec 5.1): one section per printer profile with
 * its own plate, a tick for each printer that can print it now, then one Start for all. Each start
 * takes the spool on the printer; a printer whose spool does not match
 * the file waits for the usual start dialog.
 *
 * With `upload` it prints a one-off file instead (plain printing 4.2): the printers of the file's
 * profile, one to choose, then the start dialog for it on that printer.
 */
export function PrinterChooser(props: PrinterChooserProps) {
  return 'upload' in props ? <OneOffChooser {...props} /> : <PlatesChooser {...props} />;
}

function PlatesChooser({
  title,
  plates,
  plateId: firstPlateId,
  plateFixed = false,
  notice,
  onClose,
}: PlatesChooserProps) {
  const { t } = useLingui();
  const api = useApi();
  const client = useQueryClient();
  const profiles = useQuery(profilesQuery(api)).data ?? [];
  const [chosen, setChosen] = useState<Record<string, string>>({});
  /** Ticked printers, by id, with the profile whose plate they print. */
  const [ticked, setTicked] = useState<Map<string, string>>(new Map());
  const [outcomes, setOutcomes] = useState<Record<string, Outcome> | null>(null);
  const [running, setRunning] = useState(false);
  const [byHand, setByHand] = useState<{ printerId: string; versionId: string } | null>(null);
  const me = useMe().data;
  // Whoever may add a row to some queue: a location's with `queues.rows`, a printer's own with either.
  const canQueue = me != null && (can(me, 'queues.rows') || can(me, 'prints.start'));
  const [mode, setMode] = useState<'start' | 'queue'>('start');

  const groups: Array<{ profileId: string; plates: PlateChoice[] }> = [];
  for (const entry of plates) {
    const group = groups.find((candidate) => candidate.profileId === entry.profileId);
    if (group === undefined) groups.push({ profileId: entry.profileId, plates: [entry] });
    else group.plates.push(entry);
  }
  const plateOf = (group: { profileId: string; plates: PlateChoice[] }): PlateChoice =>
    group.plates.find((entry) => entry.plateId === chosen[group.profileId]) ??
    group.plates.find((entry) => entry.plateId === firstPlateId) ??
    (group.plates[0] as PlateChoice);

  if (byHand !== null) {
    return (
      <PrintFlow
        printerId={byHand.printerId}
        startWithVersion={byHand.versionId}
        onClose={onClose}
      />
    );
  }

  const count = ticked.size;
  const started = outcomes !== null;
  const tickedIds = new Set(ticked.keys());

  function tick(profileId: string, printerIds: string[], on: boolean) {
    setTicked((was) => {
      const next = new Map(was);
      for (const id of printerIds) {
        if (on) next.set(id, profileId);
        else next.delete(id);
      }
      return next;
    });
  }

  async function start() {
    setRunning(true);
    const queue = [...ticked].flatMap(([printerId, profileId]) => {
      const group = groups.find((candidate) => candidate.profileId === profileId);
      return group === undefined ? [] : [{ printerId, versionId: plateOf(group).versionId }];
    });
    const done: Record<string, Outcome> = Object.fromEntries(
      queue.map(({ printerId }) => [printerId, { kind: 'starting' } as Outcome]),
    );
    setOutcomes({ ...done });
    // One after the other, so each preview counts the parts the starts before it took.
    for (const { printerId, versionId } of queue) {
      done[printerId] = await startOne(printerId, versionId);
      setOutcomes({ ...done });
    }
    void client.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
    void client.invalidateQueries({ queryKey: PRINT_START_KEY });
    setRunning(false);
  }

  async function startOne(printerId: string, versionId: string): Promise<Outcome> {
    try {
      const preview = await client.fetchQuery({
        ...startPreviewQuery(api, printerId, { versionId }),
        staleTime: 0,
      });
      const refusal = preview.refusals[0] ?? preview.hurdles[0];
      if (refusal !== undefined) {
        return { kind: 'refused', code: refusal, overrun: preview.bedOverrun };
      }
      if (preview.warnings.some((warning) => HOLDING_WARNINGS.has(warning.kind))) {
        return { kind: 'held' };
      }
      const answer = await startPrint(api, printerId, {
        versionId,
        spool: null,
        overrideBlock: false,
        power: 'wait',
      });
      return 'refused' in answer
        ? { kind: 'refused', code: answer.refused, overrun: null }
        : { kind: 'started' };
    } catch {
      return { kind: 'refused', code: 'unknown', overrun: null };
    }
  }

  return (
    <Modal title={title} isOpen wide onOpenChange={(open) => !open && onClose()}>
      <div className="flex min-w-0 flex-col gap-4">
        {notice}
        {canQueue && plates.length > 0 && (
          <div className="self-start">
            <SegmentedControl
              label={t`What to do`}
              labelHidden
              layout="stacked"
              options={[
                { id: 'start', label: t`Start now` },
                { id: 'queue', label: t`Into a queue` },
              ]}
              value={mode}
              onChange={setMode}
              isDisabled={running || started}
            />
          </div>
        )}
        {mode === 'queue' ? (
          <PlatesIntoQueue
            plates={plates}
            firstTicked={groups.map((group) => plateOf(group).plateId)}
            plateFixed={plateFixed}
            onClose={onClose}
          />
        ) : (
          <>
            {groups.map((group) => {
              const plate = plateOf(group);
              return (
                <ProfileSection
                  key={group.profileId}
                  name={profiles.find((entry) => entry.id === group.profileId)?.name ?? '…'}
                  plates={group.plates}
                  plate={plate}
                  plateFixed={plateFixed}
                  onPlate={(plateId) => {
                    setChosen((was) => ({ ...was, [group.profileId]: plateId }));
                    setTicked(
                      (was) => new Map([...was].filter(([, id]) => id !== group.profileId)),
                    );
                  }}
                  ticked={tickedIds}
                  canTick={!started}
                  onTick={(ids, on) => tick(group.profileId, ids, on)}
                  outcomes={outcomes ?? {}}
                  onByHand={(printerId) => setByHand({ printerId, versionId: plate.versionId })}
                />
              );
            })}
            <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap justify-end gap-2 border-rule border-t bg-surface px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] desk:-mx-6 desk:-mb-6 desk:px-6 desk:pb-6">
              {started && !running ? (
                <Button variant="brass" className="grow desk:grow-0" onPress={onClose}>
                  <Trans>Done</Trans>
                </Button>
              ) : (
                <>
                  <Button variant="quiet" isDisabled={running} onPress={onClose}>
                    <Trans>Cancel</Trans>
                  </Button>
                  <Button
                    variant="brass"
                    className="grow desk:grow-0"
                    isDisabled={count === 0}
                    isPending={running}
                    onPress={() => void start()}
                  >
                    {count === 0
                      ? t`Start`
                      : t({
                          message: plural(count, {
                            one: 'Start on # printer',
                            other: 'Start on # printers',
                          }),
                        })}
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** A printer of the one-off file's profile, as a choice: its line comes from the file's preview. */
/** What the chooser knows of a printer's start of the one-off file. */
type Check = 'checking' | 'failed' | 'done';

/** A printer of the one-off file's profile, as a choice: its line comes from the file's preview. */
function OneOffPrinter({
  entry,
  view,
  check,
}: {
  entry: PlatePrinter;
  view: PrinterView | undefined;
  check: Check;
}) {
  const { t } = useLingui();
  return (
    <Radio
      value={entry.id}
      isDisabled={check !== 'done' || !isReady(entry)}
      className="group flex min-h-11 cursor-pointer items-center gap-2.5 rounded-control px-2 py-1 outline-none data-[disabled]:cursor-default data-[selected]:bg-brass-tint data-[disabled]:opacity-60"
    >
      <span
        aria-hidden="true"
        className="field inline-flex size-4.5 shrink-0 items-center justify-center rounded-full group-data-[selected]:border-brass group-data-[focus-visible]:outline-2 group-data-[focus-visible]:outline-brass-hi group-data-[focus-visible]:outline-offset-2"
      >
        <span className="hidden size-2.5 rounded-full bg-brass group-data-[selected]:block" />
      </span>
      <PrinterLabel
        entry={entry}
        view={view}
        ready={
          check === 'checking'
            ? t`Checking…`
            : check === 'failed'
              ? t`Could not check this printer.`
              : t({ message: 'Free', context: 'a printer' })
        }
        withFilament={check === 'done'}
      />
    </Radio>
  );
}

/** Answers of a start preview that say the file is no longer a one-off file the farm keeps. */
const GONE: ReadonlySet<string> = new Set(['upload_not_found', 'upload_not_one_off']);

/**
 * Print once of a one-off file (plain printing 4.2): the printers of its profile, those that can
 * take it first, each with what stands in its way; the chosen one opens the start dialog.
 */
function OneOffChooser({ title, upload, notice, onClose }: OneOffChooserProps) {
  const { t } = useLingui();
  const api = useApi();
  const headingId = useId();
  const printers = useQuery(printersQuery(api));
  const views = (printers.data ?? []).filter(
    (view) => upload.profileId !== null && view.profileId === upload.profileId,
  );
  const previews = useQueries({
    queries: views.map((view) => ({
      ...startPreviewQuery(api, view.id, { uploadId: upload.id }),
      // One more try for a passing hiccup, then the row says it could not check.
      retry: (count: number, error: unknown) => count < 1 && retryQuery(count, error),
      retryDelay: 500,
    })),
  });
  const [chosen, setChosen] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);

  if (starting !== null) {
    return <PrintFlow printerId={starting} startWithUpload={upload} onClose={onClose} />;
  }

  const checks = previews.map(
    (preview): Check =>
      preview.data !== undefined ? 'done' : preview.isError ? 'failed' : 'checking',
  );
  const gone =
    previews.length > 0 &&
    previews.every(
      (preview) =>
        preview.error instanceof ApiError &&
        preview.error.code !== null &&
        GONE.has(preview.error.code),
    );
  const rows = views.map((view, at) => {
    const preview = previews[at]?.data;
    const entry: PlatePrinter = {
      id: view.id,
      name: view.name,
      refusals: preview?.refusals ?? [],
      hurdles: preview?.hurdles ?? [],
      bedOverrun: preview?.bedOverrun ?? null,
      onPrinter: false,
    };
    return { entry, view, check: checks[at] ?? 'checking' };
  });
  // Those that can take it first, then those a person settles something on, then the rest; the
  // printers keep their order while any is still checking, so no row moves under the pointer.
  const rank = ({ entry, check }: (typeof rows)[number]) =>
    check !== 'done' ? 3 : entry.refusals.length > 0 ? 2 : entry.hurdles.length > 0 ? 1 : 0;
  const entries = checks.includes('checking')
    ? rows
    : rows
        .map((row, at) => ({ row, order: rank(row) * 1000 + at }))
        .sort((a, b) => a.order - b.order)
        .map(({ row }) => row);
  const picked = entries.find(
    ({ entry, check }) => entry.id === chosen && check === 'done' && isReady(entry),
  );
  const profileName = upload.profileName;
  const pickedName = picked?.entry.name ?? '';

  return (
    <Modal title={title} isOpen wide onOpenChange={(open) => !open && onClose()}>
      <div className="flex min-w-0 flex-col gap-4">
        {notice}
        <section
          {...(profileName === null
            ? { 'aria-label': t`Printers` }
            : { 'aria-labelledby': headingId })}
          className="flex min-w-0 flex-col gap-2"
        >
          {profileName !== null && (
            <h3 id={headingId} className="m-0 flex min-h-11 items-center font-semibold">
              {profileName}
            </h3>
          )}
          {upload.profileId === null ? (
            <p className="m-0 text-muted">
              <Trans>The farm cannot tell which printer profile this file is for.</Trans>
            </p>
          ) : printers.data === undefined ? (
            <p role={printers.isError ? 'alert' : 'status'} className="m-0 text-muted">
              {printers.isError ? (
                <Trans>Could not load the printers.</Trans>
              ) : (
                <Trans>Loading the printers…</Trans>
              )}
            </p>
          ) : gone ? (
            <p role="alert" className="m-0 text-muted">
              <Trans>This file is no longer on the farm.</Trans>
            </p>
          ) : entries.length === 0 ? (
            <p className="m-0 text-muted">
              <Trans>No printer has this file’s profile.</Trans>
            </p>
          ) : (
            <RadioGroup
              {...(profileName === null
                ? { 'aria-label': t`Printers` }
                : { 'aria-labelledby': headingId })}
              value={chosen}
              onChange={setChosen}
              className="flex min-w-0 flex-col gap-1"
            >
              {entries.map(({ entry, view, check }) => (
                <OneOffPrinter key={entry.id} entry={entry} view={view} check={check} />
              ))}
            </RadioGroup>
          )}
        </section>
        <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap justify-end gap-2 border-rule border-t bg-surface px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] desk:-mx-6 desk:-mb-6 desk:px-6 desk:pb-6">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          {!gone && (
            <Button
              variant="brass"
              className="grow desk:grow-0"
              isDisabled={picked === undefined}
              onPress={() => setStarting(picked?.entry.id ?? null)}
            >
              {picked === undefined ? t`Print` : t`Print on ${pickedName}`}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
