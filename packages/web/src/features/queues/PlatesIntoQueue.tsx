import { Time } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { keepPreviousData, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { type Api, errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { profilesQuery } from '../../app/models.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { useDuration } from '../../app/units.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select, type SelectOption } from '../../ui/Select.tsx';
import { useStateLook } from '../farm/states.tsx';
import { PrintTimeSource } from '../printing/PrintTimeSource.tsx';
import { useSpoolTitle } from '../spools/spoolTitle.ts';
import { type QueueCatalog, useQueueCatalog } from './catalog.ts';
import {
  type GroupChoice,
  locationQueuesQuery,
  printerQueuesQuery,
  QUEUES_KEY,
  type Queue,
} from './queries.ts';
import { useConditionsLine, useQueueName } from './queueText.ts';
import { RowColour, type RuleDrafts, rulesIncomplete, storedRules } from './RowColour.tsx';
import { usePriorityOptions } from './RowDialog.tsx';
import { splitByProfile } from './split.ts';

/** A plate the print dialog offers, with the printer profile it was sliced for. */
export interface QueuePlate {
  plateId: string;
  profileId: string;
}

/** The choice of the queue list that puts a row into each ticked printer's Manual queue. */
const PRINTERS = 'printers';

/** Ticked plates that make the same parts, which become the variants of one row. */
interface PartSet {
  key: string;
  parts: string[];
  /** The ticked plates, the one that gives the most of the first part first, then by name. */
  plateIds: string[];
}

/** A row the dialog is about to add. */
interface RowToAdd {
  /** Names the row in the dialog's memory of what it already added. */
  key: string;
  queueId: string;
  plateIds: string[];
  targets: Record<string, number>;
  rules: ReturnType<typeof storedRules>;
  group: GroupChoice;
  /** The printer whose Manual queue takes it; null for a queue picked from the list. */
  printer: PrinterView | null;
}

function partsOf(catalog: QueueCatalog, plateId: string): string[] {
  return Object.entries(catalog.plate(plateId)?.yields ?? {})
    .filter(([, count]) => count > 0)
    .map(([partId]) => partId)
    .sort();
}

/** The ticked plates grouped by the parts they make (a row's variants make the same parts). */
function partSets(catalog: QueueCatalog, ticked: readonly string[]): PartSet[] {
  const sets = new Map<string, PartSet>();
  for (const plateId of ticked) {
    const parts = partsOf(catalog, plateId);
    if (parts.length === 0) continue;
    const key = parts.join(',');
    const set = sets.get(key) ?? { key, parts, plateIds: [] };
    set.plateIds.push(plateId);
    sets.set(key, set);
  }
  return [...sets.values()].map((set) => {
    const first = set.parts[0] ?? '';
    const gives = (plateId: string) => catalog.plate(plateId)?.yields[first] ?? 0;
    const name = (plateId: string) => catalog.plate(plateId)?.name ?? '';
    return {
      ...set,
      plateIds: [...set.plateIds].sort(
        (a, b) => gives(b) - gives(a) || name(a).localeCompare(name(b)),
      ),
    };
  });
}

/** `count` shared between `n`: the first `count mod n` take one more. */
export function shareOf(count: number, n: number, index: number): number {
  return Math.floor(count / n) + (index < count % n ? 1 : 0);
}

/** The groups after the first row took `first`: the rest of the dialog's rows join it. */
function joinAfter(first: GroupChoice): GroupChoice {
  return 'join' in first ? first : { join: first.newAt };
}

function previewQuery(api: Api, queueId: string, rows: RowToAdd[]) {
  const body = rows.map(({ plateIds, targets }) => ({ plateIds, targets }));
  return {
    queryKey: [...QUEUES_KEY, 'rows-preview', queueId, body],
    enabled: queueId !== '' && body.length > 0,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await api.POST('/api/queues/{id}/rows/preview', {
        params: { path: { id: queueId } },
        body: { rows: body },
      });
      return data ?? null;
    },
  };
}

/**
 * "Into a queue" of the print dialog (owner, 24 November; `docs/design/into-queue`): the plates of
 * each profile as ticks, which become the variants of one row; how many in parts; one queue from the
 * locations' and printers' queues, or the Manual queues of ticked printers with a row each and the
 * count split between them; the colour, the priority and a rough forecast.
 */
export function PlatesIntoQueue({
  plates,
  firstTicked,
  plateFixed,
  onClose,
}: {
  plates: readonly QueuePlate[];
  /** The plates ticked when the mode opens, such as those start mode showed. */
  firstTicked: readonly string[];
  /** The dialog prints one plate only: it is shown, not ticked. */
  plateFixed: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const spoolTitle = useSpoolTitle();
  const api = useApi();
  const queryClient = useQueryClient();
  const dates = useDates();
  const duration = useDuration();
  const queueName = useQueueName();
  const conditions = useConditionsLine();
  const priority = usePriorityOptions();
  const stateLook = useStateLook();
  const catalog = useQueueCatalog();
  const me = useMe().data;
  const mayLocation = me != null && can(me, 'queues.rows');
  const profiles = useQuery(profilesQuery(api)).data ?? [];
  const allPrinters = useQuery(printersQuery(api)).data ?? [];

  const [ticked, setTicked] = useState<string[]>([...firstTicked]);
  const [tickedPrinters, setTickedPrinters] = useState<string[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const [rules, setRules] = useState<RuleDrafts>({});
  const [triedSave, setTriedSave] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);

  const profileIds = [...new Set(plates.map((plate) => plate.profileId))];
  const profileName = (id: string) => profiles.find((profile) => profile.id === id)?.name ?? '';
  const printers = allPrinters.filter(
    (printer) => printer.profileId !== null && profileIds.includes(printer.profileId),
  );
  const locations = [
    ...new Map(printers.map((printer) => [printer.location.id, printer.location])).values(),
  ];
  const locationQueues = useQueries({
    queries: locations.map((location) => ({
      ...locationQueuesQuery(api, location.id),
      enabled: mayLocation,
    })),
  });
  const printerQueues = useQueries({
    queries: printers.map((printer) => printerQueuesQuery(api, printer.id)),
  });
  const manualOf = (printerId: string) =>
    printerQueues[printers.findIndex((printer) => printer.id === printerId)]?.data?.own.find(
      (queue) => queue.preset === 'manual',
    );

  const queues = new Map<string, Queue>();
  const options: SelectOption[] = [];
  const lineOf = (queue: Queue) =>
    queue.preset === 'manual'
      ? t`first, the first free printer takes it`
      : (conditions(queue) ?? undefined);
  const option = (id: string, label: string, line: string | undefined, section: string) => ({
    id,
    label,
    section,
    ...(line === undefined ? {} : { line }),
  });
  if (mayLocation) {
    locations.forEach((location, index) => {
      for (const queue of [...(locationQueues[index]?.data ?? [])].sort(
        (a, b) => a.position - b.position,
      )) {
        queues.set(queue.id, queue);
        // With several locations the field names the location too, since it shows no section.
        const label =
          locations.length > 1 ? `${queueName(queue)}, ${location.name}` : queueName(queue);
        options.push(option(queue.id, label, lineOf(queue), location.name));
      }
    });
  }
  const own = t`Printers’ own queues`;
  options.push(
    option(PRINTERS, t`Manual queues of printers`, t`first, on the printers you tick`, own),
  );
  printers.forEach((printer, index) => {
    for (const queue of printerQueues[index]?.data?.own ?? []) {
      if (queue.preset === 'manual') continue;
      queues.set(queue.id, queue);
      options.push(option(queue.id, `${printer.name}: ${queueName(queue)}`, lineOf(queue), own));
    }
  });

  const firstLocationQueues = [...(locationQueues[0]?.data ?? [])].sort(
    (a, b) => a.position - b.position,
  );
  const fallback = mayLocation
    ? (firstLocationQueues.find((queue) => queue.preset === 'day') ?? firstLocationQueues[0])
    : undefined;
  const destination = chosen ?? fallback?.id ?? (mayLocation ? null : PRINTERS);
  const toPrinters = destination === PRINTERS;
  const queue = destination === null || toPrinters ? undefined : queues.get(destination);
  const groups = queue === undefined || queue.preset === 'manual' ? [] : priority(queue, catalog);
  const group = groups.find((entry) => entry.id === groupKey) ?? groups.at(-1);

  const sets = partSets(catalog, plateFixed ? firstTicked : ticked);
  const allParts = [...new Set(sets.flatMap((set) => set.parts))];
  const countOf = (set: PartSet, partId: string) =>
    counts[`${set.key}:${partId}`] ?? catalog.plate(set.plateIds[0] ?? '')?.yields[partId] ?? 1;
  const profileOf = (plateId: string) => catalog.plate(plateId)?.profileId;
  /** The ticked printers that can print a plate of the set, in the order of the farm's list. */
  const printersFor = (set: PartSet) =>
    printers.filter(
      (printer) =>
        tickedPrinters.includes(printer.id) &&
        set.plateIds.some((plateId) => profileOf(plateId) === printer.profileId),
    );

  const rows: RowToAdd[] = [];
  if (toPrinters) {
    const seen = new Set<string>();
    for (const set of sets) {
      const takers = printersFor(set);
      takers.forEach((printer, index) => {
        const manual = manualOf(printer.id);
        if (manual === undefined) return;
        rows.push({
          key: `${manual.id}:${set.key}`,
          queueId: manual.id,
          plateIds: set.plateIds.filter((plateId) => profileOf(plateId) === printer.profileId),
          targets: Object.fromEntries(
            set.parts.map((partId) => [
              partId,
              shareOf(countOf(set, partId), takers.length, index),
            ]),
          ),
          rules: storedRules(rules, set.parts),
          group: seen.has(manual.id) ? { join: 1 } : { newAt: 1 },
          printer,
        });
        seen.add(manual.id);
      });
    }
  } else if (queue !== undefined) {
    const first: GroupChoice = group?.choice ?? { newAt: 1 };
    sets.forEach((set, index) => {
      rows.push({
        key: `${queue.id}:${set.key}`,
        queueId: queue.id,
        plateIds: set.plateIds,
        targets: Object.fromEntries(set.parts.map((partId) => [partId, countOf(set, partId)])),
        rules: storedRules(rules, set.parts),
        group: index === 0 ? first : joinAfter(first),
        printer: null,
      });
    });
  }
  const valid = rows.filter((row) => Object.values(row.targets).every((count) => count > 0));

  const forecastQueues = [...new Set(valid.map((row) => row.queueId))];
  const forecasts = useQueries({
    queries: forecastQueues.map((queueId) =>
      previewQuery(
        api,
        queueId,
        valid.filter((row) => row.queueId === queueId),
      ),
    ),
  });

  async function save() {
    setTriedSave(true);
    if (rulesIncomplete(rules)) return;
    setPending(true);
    setError(null);
    const done = [...added];
    try {
      for (const row of valid) {
        if (done.includes(row.key)) continue;
        const { error: failure } = await api.POST('/api/queues/{id}/rows', {
          params: { path: { id: row.queueId } },
          body: {
            plateIds: row.plateIds,
            targets: row.targets,
            rules: row.rules,
            group: row.group,
          },
        });
        if (failure !== undefined) {
          const reason = errorMessage(failure) ?? t`The server refused it.`;
          const name = row.printer?.name ?? '';
          setError(
            row.printer === null
              ? t`The print was not put into the queue. ${reason}`
              : t`Not put into the Manual queue of ${name}. ${reason}`,
          );
          return;
        }
        done.push(row.key);
        setAdded([...done]);
      }
      await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
      onClose();
    } finally {
      setPending(false);
    }
  }

  const splitLine = (partId: string, count: number, plateIds: string[]) =>
    splitByProfile(
      count,
      plateIds.flatMap((plateId) => {
        const plate = catalog.plate(plateId);
        return plate === undefined
          ? []
          : [
              {
                id: plateId,
                profileId: plate.profileId,
                gives: plate.yields[partId] ?? 0,
                printS: plate.printS ?? 0,
              },
            ];
      }),
    ).map((entry) => {
      const made = entry.plates
        .map((plate) => `${plate.count} × «${catalog.plate(plate.id)?.name ?? ''}»`)
        .join(' + ');
      const time = duration(entry.printS);
      const parts = entry.parts;
      return {
        profileId: entry.profileId,
        text: entry.parts > count ? t`${made} = ${parts}, ${time}` : t`${made}, ${time}`,
      };
    });

  const tickedPrinterCount = new Set(valid.map((row) => row.printer?.id)).size;
  const reason =
    sets.length === 0
      ? t`Tick at least one plate.`
      : toPrinters && tickedPrinters.length === 0
        ? t`Tick at least one printer.`
        : null;
  const format = (at: string | null) =>
    at === null
      ? null
      : dates.format(new Date(at), {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });

  return (
    <>
      <Select
        label={t`Queue`}
        layout="stacked"
        labelSize="small"
        value={destination ?? ''}
        onChange={(id) => {
          setChosen(id);
          setGroupKey(null);
        }}
        options={options}
      />
      {!plateFixed && !toPrinters && (
        <p className="m-0 text-muted">
          <Trans>
            The ticked plates become variants of one row. On equal terms the one that gives more
            goes first.
          </Trans>
        </p>
      )}
      {profileIds.map((profileId) => (
        <ProfilePlates
          key={profileId}
          name={profileName(profileId)}
          plates={plates.filter((plate) => plate.profileId === profileId)}
          catalog={catalog}
          fixed={plateFixed}
          ticked={ticked}
          onTick={(plateId, on) =>
            setTicked(on ? [...ticked, plateId] : ticked.filter((id) => id !== plateId))
          }
          printers={
            toPrinters
              ? printers
                  .filter((printer) => printer.profileId === profileId)
                  .map((printer) => ({
                    printer,
                    line: [
                      stateLook(printer.state).label,
                      printer.spool === null ? null : spoolTitle(printer.spool),
                    ]
                      .filter((part) => part != null)
                      .join(', '),
                    canTick: sets.some((set) =>
                      set.plateIds.some((plateId) => profileOf(plateId) === profileId),
                    ),
                  }))
              : null
          }
          tickedPrinters={tickedPrinters}
          onTickPrinter={(printerId, on) =>
            setTickedPrinters(
              on ? [...tickedPrinters, printerId] : tickedPrinters.filter((id) => id !== printerId),
            )
          }
        />
      ))}
      {sets.map((set) => (
        <div key={set.key} className="flex flex-col gap-2 border-rule border-t pt-4">
          {set.parts.map((partId) => {
            const partName = catalog.partName(partId);
            const count = countOf(set, partId);
            const takers = printersFor(set);
            const lines = toPrinters
              ? takers.map((printer, index) => {
                  const share = shareOf(count, takers.length, index);
                  const own = set.plateIds.filter(
                    (plateId) => profileOf(plateId) === printer.profileId,
                  );
                  const split = splitLine(partId, share, own)[0]?.text ?? '';
                  return { key: printer.id, who: printer.name, text: `${share} · ${split}` };
                })
              : splitLine(partId, count, set.plateIds).map((entry) => ({
                  key: entry.profileId,
                  who: profileName(entry.profileId),
                  text: entry.text,
                }));
            return (
              <div key={partId} className="flex flex-col gap-2">
                <NumberField
                  label={
                    toPrinters ? t`How many, all together: ${partName}` : t`How many: ${partName}`
                  }
                  labelSize="small"
                  minValue={1}
                  maxValue={1_000_000}
                  value={count}
                  onChange={(value) => setCounts({ ...counts, [`${set.key}:${partId}`]: value })}
                  incrementLabel={t`More`}
                  decrementLabel={t`Fewer`}
                />
                {lines.length > 0 && (
                  <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-meta text-muted">
                    {lines.map((line) => (
                      <li key={line.key} className="flex flex-wrap gap-x-1.5">
                        <span className="text-text">{line.who}:</span>
                        <span>{line.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      ))}
      {groups.length > 0 && (
        <Select
          label={t`Priority`}
          layout="stacked"
          labelSize="small"
          value={group?.id ?? ''}
          onChange={setGroupKey}
          options={groups.map(({ id, label }) => ({ id, label }))}
          description={t`Rows of one group have equal priority: a printer takes whichever fits better.`}
        />
      )}
      {allParts.length > 0 && (
        <div className="border-rule border-t pt-4">
          <RowColour
            parts={allParts}
            rules={rules}
            onChange={setRules}
            catalog={catalog}
            note={<Trans>The printer takes the plate only with a matching spool loaded.</Trans>}
            showProblem={triedSave}
          />
        </div>
      )}
      <Forecast
        lines={
          toPrinters
            ? forecastQueues.flatMap((queueId, index) => {
                const data = forecasts[index]?.data;
                const name = valid.find((row) => row.queueId === queueId)?.printer?.name ?? '';
                if (data == null) return [];
                const start = format(data.startsAt);
                const end = format(data.endsAt);
                return [
                  start === null || end === null
                    ? t`${name}: ends beyond the presence that is known`
                    : t`${name}: starts ≈ ${start}, ends ≈ ${end}`,
                ];
              })
            : (() => {
                const data = forecasts[0]?.data;
                if (data == null) return [];
                const start = format(data.startsAt);
                const end = format(data.endsAt);
                return [
                  ...(start === null
                    ? []
                    : [t`Starts after what the queue already holds, ≈ ${start}`]),
                  end === null ? t`Ends beyond the presence that is known` : t`Ends ≈ ${end}`,
                ];
              })()
        }
        total={forecasts.reduce(
          (sum, entry) =>
            entry.data == null
              ? sum
              : { plates: sum.plates + entry.data.plates, printS: sum.printS + entry.data.printS },
          { plates: 0, printS: 0 },
        )}
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center justify-end gap-2 border-rule border-t bg-surface px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] desk:-mx-6 desk:-mb-6 desk:px-6 desk:pb-6">
        {reason !== null && <span className="text-meta text-muted desk:mr-auto">{reason}</span>}
        <Button variant="quiet" isDisabled={pending} onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          className="grow desk:grow-0"
          isPending={pending}
          isDisabled={reason !== null || valid.length === 0}
          onPress={() => void save()}
        >
          {toPrinters
            ? t({
                message: plural(tickedPrinterCount, {
                  one: 'Put on # printer',
                  other: 'Put on # printers',
                }),
              })
            : t`Put into queue`}
        </Button>
      </div>
    </>
  );
}

/** The rough forecast: plates and printing time in all, then a line per queue or printer. */
function Forecast({
  lines,
  total,
}: {
  lines: string[];
  total: { plates: number; printS: number };
}) {
  const { t } = useLingui();
  const duration = useDuration();
  if (total.plates === 0 && lines.length === 0) return null;
  const plates = total.plates;
  const time = duration(total.printS);
  return (
    <div className="flex flex-col gap-1 border-rule border-t pt-4">
      <span className="flex items-center gap-1.5 font-medium text-label">
        <Time size={16} aria-hidden="true" />
        <Trans>Rough forecast</Trans>
      </span>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-muted">
        <li>
          {t({
            message: plural(plates, {
              one: `# plate, ${time} of printing`,
              other: `# plates, ${time} of printing`,
            }),
          })}
        </li>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** One profile: its plates to tick, and in "Manual queues of printers" its printers beside them. */
function ProfilePlates({
  name,
  plates,
  catalog,
  fixed,
  ticked,
  onTick,
  printers,
  tickedPrinters,
  onTickPrinter,
}: {
  name: string;
  plates: readonly QueuePlate[];
  catalog: QueueCatalog;
  fixed: boolean;
  ticked: readonly string[];
  onTick: (plateId: string, on: boolean) => void;
  printers: Array<{ printer: PrinterView; line: string; canTick: boolean }> | null;
  tickedPrinters: readonly string[];
  onTickPrinter: (printerId: string, on: boolean) => void;
}) {
  const { t } = useLingui();
  const duration = useDuration();
  const headingId = useId();
  const plateLine = (plateId: string) => {
    const plate = catalog.plate(plateId);
    if (plate === undefined) return null;
    const yields = Object.entries(plate.yields).filter(([, count]) => count > 0);
    const perPrint = yields[0]?.[1] ?? 0;
    const gives =
      yields.length === 1
        ? t`${perPrint} per print`
        : yields.map(([partId, count]) => `${count} × ${catalog.partName(partId)}`).join(', ');
    return (
      <span className="flex flex-wrap items-center gap-x-1.5 text-meta text-muted">
        <span>{gives}</span>
        {plate.printS !== null && (
          <>
            <span>·</span>
            <span className="mono">{duration(plate.printS)}</span>
            <PrintTimeSource fromHistory={plate.fromHistory} slicerS={null} interactive={false} />
          </>
        )}
      </span>
    );
  };
  const plateList = fixed ? (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {plates.map((plate) => (
        <li key={plate.plateId} className="flex flex-col gap-0.5 px-2 py-1">
          <span className="font-medium">{catalog.plate(plate.plateId)?.name}</span>
          {plateLine(plate.plateId)}
        </li>
      ))}
    </ul>
  ) : (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {plates.map((plate) => {
        const on = ticked.includes(plate.plateId);
        return (
          <li
            key={plate.plateId}
            className={`flex flex-col rounded-control px-2 ${on ? 'bg-brass-tint' : ''}`}
          >
            <Checkbox
              isSelected={on}
              onChange={(next) => onTick(plate.plateId, next)}
              className="min-w-0 py-1"
            >
              <span className="flex min-w-0 flex-col gap-0.5 break-words">
                <span className="font-medium">{catalog.plate(plate.plateId)?.name}</span>
                {plateLine(plate.plateId)}
              </span>
            </Checkbox>
          </li>
        );
      })}
    </ul>
  );
  return (
    <fieldset aria-labelledby={headingId} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <h3 id={headingId} className="m-0 flex min-h-11 items-center font-semibold">
        {name}
      </h3>
      {printers === null ? (
        plateList
      ) : (
        <div className="grid gap-4 desk:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-meta text-muted">
              <Trans>Plates</Trans>
            </span>
            {plateList}
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-meta text-muted">
              <Trans>Printers</Trans>
            </span>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {printers.map(({ printer, line, canTick }) => {
                const on = tickedPrinters.includes(printer.id);
                return (
                  <li
                    key={printer.id}
                    className={`flex flex-col rounded-control px-2 ${on ? 'bg-brass-tint' : ''}`}
                  >
                    <Checkbox
                      isSelected={on}
                      isDisabled={!canTick}
                      onChange={(next) => onTickPrinter(printer.id, next)}
                      className="min-w-0 py-1"
                    >
                      <span className="flex min-w-0 flex-col gap-0.5 break-words">
                        <span className="font-medium">{printer.name}</span>
                        <span className="text-meta text-muted">{line}</span>
                      </span>
                    </Checkbox>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </fieldset>
  );
}
