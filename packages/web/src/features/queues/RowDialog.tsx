import { Add, ArrowDown, ArrowUp, Close } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { useDuration } from '../../app/units.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { nearestDeadline } from '../production/orderDates.ts';
import type { QueueCatalog } from './catalog.ts';
import { type GroupChoice, groupsOf, QUEUES_KEY, type Queue, type QueueRow } from './queries.ts';
import { useQueueName } from './queueText.ts';
import { RowColour, type RuleDrafts, rulesIncomplete, storedRules } from './RowColour.tsx';
import { rowTitle } from './RowLine.tsx';
import { splitByProfile } from './split.ts';

/**
 * The choices of the priority list: existing groups and new groups between them (owner, 24 Nov).
 * `without` is a row already in the queue, left out of the names. A group it has to itself stays in
 * the list, since that is where it is now; a new group right before or after that one would change
 * nothing, so neither is offered.
 */
export function usePriorityOptions(): (
  queue: Pick<Queue, 'rows'>,
  catalog: QueueCatalog,
  without?: string,
) => Array<{ id: string; label: string; choice: GroupChoice }> {
  const { t } = useLingui();
  return (queue, catalog, without) => {
    const groups = groupsOf(queue).map(({ group, rows }) => ({
      group,
      members: rows.filter((row) => row.id !== without),
    }));
    const alone = (index: number) => groups[index]?.members.length === 0;
    const last = Math.max(0, ...queue.rows.map((row) => row.group)) + 1;
    const options: Array<{ id: string; label: string; choice: GroupChoice }> = [];
    groups.forEach(({ group, members }, index) => {
      const shown = index + 1;
      if (!alone(index) && !alone(index - 1)) {
        options.push({
          id: `new:${group}`,
          label: index === 0 ? t`New group, first` : t`New group between ${index} and ${shown}`,
          choice: { newAt: group },
        });
      }
      const names = members.map((row) => `«${rowTitle(row, catalog)}»`).join(', ');
      options.push({
        id: `join:${group}`,
        label: alone(index)
          ? t`Group ${shown}, this print alone`
          : t`Group ${shown}, with ${names}`,
        choice: { join: group },
      });
    });
    if (!alone(groups.length - 1)) {
      options.push({
        id: `new:${last}`,
        label: groups.length === 0 ? t`First group` : t`New group, last`,
        choice: { newAt: last },
      });
    }
    return options;
  };
}

/** The parts the plate makes, by its printable version's yields. */
function partsOf(catalog: QueueCatalog, plateId: string | undefined): string[] {
  if (plateId === undefined) return [];
  return Object.entries(catalog.plate(plateId)?.yields ?? {})
    .filter(([, count]) => count > 0)
    .map(([partId]) => partId)
    .sort();
}

/**
 * Adds a row to a queue or changes one (scheduler rethink spec 5, 14.1): its plates in order, how
 * many to make in parts with how that splits into plates, its colour, its queue and its priority.
 */
export function RowDialog({
  isOpen,
  onClose,
  queue,
  queues,
  row,
  copyOf,
  catalog,
  firstPlateId,
}: {
  isOpen: boolean;
  onClose: () => void;
  queue: Queue;
  /** The queues the row may move to. */
  queues: Queue[];
  /** The row to change; null adds one. */
  row: QueueRow | null;
  /** A row the new one starts as a copy of; the row itself stays as it is. */
  copyOf?: QueueRow;
  catalog: QueueCatalog;
  /** A plate a new row starts with. */
  firstPlateId?: string;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const dates = useDates();
  const duration = useDuration();
  const queueName = useQueueName();
  const priority = usePriorityOptions();
  /** What the dialog starts from: the row it changes or copies. */
  const base = row ?? copyOf ?? null;
  /** A new row takes no archived plate, so a copy starts without them. */
  const leftOut = (copyOf?.plateIds ?? []).filter((id) => catalog.plate(id)?.archived === true);
  const [plateIds, setPlateIds] = useState<string[]>(
    base?.plateIds.filter((id) => !leftOut.includes(id)) ??
      (firstPlateId === undefined ? [] : [firstPlateId]),
  );
  const startParts = partsOf(catalog, base?.plateIds[0] ?? firstPlateId);
  const [targets, setTargets] = useState<Record<string, number | null>>(
    base?.targets ??
      Object.fromEntries(
        startParts.map((partId) => [
          partId,
          catalog.plate(firstPlateId ?? '')?.yields[partId] ?? 1,
        ]),
      ),
  );
  const [rules, setRules] = useState<RuleDrafts>(base?.rules ?? {});
  /** The order the row is for, or null for a row outside orders (shared order counter 6.1). */
  const [orderId, setOrderId] = useState<string | null>(base?.orderId ?? null);
  const [queueId, setQueueId] = useState(queue.id);
  const target = queues.find((candidate) => candidate.id === queueId) ?? queue;
  const options = priority(target, catalog, row?.id);
  const currentKey =
    row !== null && queueId === queue.id ? `join:${row.group}` : (options.at(-1)?.id ?? '');
  const [groupKey, setGroupKey] = useState(currentKey);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [triedSave, setTriedSave] = useState(false);

  const parts = partsOf(catalog, plateIds[0]);
  const order = catalog.order(base?.orderId ?? null);
  const deadline = order === undefined ? null : nearestDeadline(order);
  const chosen = catalog.order(orderId);
  const fromOrder = orderId !== null;
  /** A changed row whose kind changes starts its count afresh (spec 5.8, 6.1d). */
  const sameKind = row !== null && orderId === row.orderId;
  const needOf = (candidate: typeof chosen, partId: string | undefined) =>
    candidate?.needs.find((need) => need.partId === partId);
  /**
   * Active orders that still need a part the plate makes, oldest first (spec 6.1c), and the order
   * a changed or copied row is from, so it can keep it or go outside orders (spec 6.1d).
   */
  const orderChoices =
    parts.length === 0
      ? []
      : catalog.orders
          .filter(
            (one) =>
              one.id === base?.orderId ||
              (one.state === 'active' &&
                parts.some((partId) => (needOf(one, partId)?.left ?? 0) > 0)),
          )
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  function choose(next: string) {
    const id = next === 'outside' ? null : next;
    setOrderId(id);
    if (base !== null && id === base.orderId) {
      setTargets(base.targets);
      setRules(base.rules);
      return;
    }
    if (id === null) {
      setTargets(
        Object.fromEntries(
          parts.map((partId) => [partId, catalog.plate(plateIds[0] ?? '')?.yields[partId] ?? 1]),
        ),
      );
      if (base === null) setRules({});
      return;
    }
    setTargets(Object.fromEntries(parts.map((partId) => [partId, null])));
    const picked = catalog.order(id);
    setRules(
      Object.fromEntries(
        parts.flatMap((partId) => {
          const own = picked?.parts.find((part) => part.partId === partId)?.rules ?? [];
          const kept = rules[partId] ?? [];
          if (own.length === 0) return base === null || kept.length === 0 ? [] : [[partId, kept]];
          return [[partId, own]];
        }),
      ) as RuleDrafts,
    );
  }
  const sameParts = (plateId: string) => partsOf(catalog, plateId).join() === parts.join();
  const candidates = catalog.plates.filter(
    (plate) =>
      !plate.archived &&
      !plate.service &&
      !plateIds.includes(plate.id) &&
      (plateIds.length === 0 || sameParts(plate.id)),
  );

  function move(index: number, by: -1 | 1) {
    const next = [...plateIds];
    const [taken] = next.splice(index, 1);
    if (taken === undefined) return;
    next.splice(index + by, 0, taken);
    setPlateIds(next);
  }

  function addPlate(plateId: string) {
    if (plateIds.length === 0) {
      const own = partsOf(catalog, plateId);
      setTargets(
        Object.fromEntries(
          own.map((partId) => [partId, catalog.plate(plateId)?.yields[partId] ?? 1]),
        ),
      );
      setRules({});
    }
    setPlateIds([...plateIds, plateId]);
  }

  async function save() {
    setTriedSave(true);
    if (rulesIncomplete(rules)) return;
    setPending(true);
    setError(null);
    try {
      const body = {
        plateIds,
        targets: Object.fromEntries(
          parts.map((partId) => [partId, partId in targets ? (targets[partId] ?? null) : 1]),
        ),
        rules: storedRules(rules, Object.keys(rules)),
      };
      const group = options.find((option) => option.id === groupKey)?.choice ?? { newAt: 1 };
      if (row === null) {
        const { error: failure } = await api.POST('/api/queues/{id}/rows', {
          params: { path: { id: queueId } },
          body: { ...body, group, orderId },
        });
        if (failure !== undefined) {
          setError(errorMessage(failure) ?? t`The print was not added.`);
          return;
        }
      } else {
        const { error: failure } = await api.PATCH('/api/queue-rows/{id}', {
          params: { path: { id: row.id } },
          body: orderId === row.orderId ? body : { ...body, orderId },
        });
        if (failure !== undefined) {
          setError(errorMessage(failure) ?? t`The row did not change.`);
          return;
        }
        if (groupKey !== currentKey || queueId !== queue.id) {
          const { error: moved } = await api.PUT('/api/queue-rows/{id}/place', {
            params: { path: { id: row.id } },
            body: { queueId, group },
          });
          if (moved !== undefined) {
            setError(errorMessage(moved) ?? t`The row did not move.`);
            return;
          }
        }
      }
      await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
      onClose();
    } finally {
      setPending(false);
    }
  }

  const progress = sameKind ? row?.progress : undefined;
  const splitParts = parts[0];
  const left =
    splitParts === undefined
      ? 0
      : Math.max(
          0,
          (targets[splitParts] ?? needOf(chosen, splitParts)?.left ?? 0) -
            (progress?.[splitParts]?.made ?? 0) -
            (progress?.[splitParts]?.printing ?? 0),
        );
  const split = splitByProfile(
    left,
    plateIds.flatMap((plateId) => {
      const plate = catalog.plate(plateId);
      return plate === undefined || splitParts === undefined
        ? []
        : [
            {
              id: plateId,
              profileId: plate.profileId,
              gives: plate.yields[splitParts] ?? 0,
              printS: plate.printS ?? 0,
            },
          ];
    }),
  );
  const profileName = (profileId: string) =>
    catalog.plates
      .map((plate) => catalog.plate(plate.id))
      .find((plate) => plate?.profileId === profileId)?.profileName ?? '';

  return (
    <Modal
      title={copyOf === undefined ? t`Print in the queue` : t`Copy «${rowTitle(copyOf, catalog)}»`}
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      wide
    >
      {order !== undefined && (
        <p className="m-0 text-muted">
          <Trans>Order</Trans>{' '}
          <Link to="/orders/$orderId" params={{ orderId: order.id }} className="text-brass-hi">
            {order.name}
          </Link>
          {deadline !== null &&
            ` · ${t`due ${dates.format(new Date(deadline), { day: 'numeric', month: 'short' })}`}`}
        </p>
      )}
      {copyOf !== undefined && (!fromOrder || orderId === copyOf.orderId) && (
        <p className="m-0 text-muted">
          {fromOrder ? (
            <Trans>
              Both rows draw on the order’s count, so the order gets no more than it needs.
            </Trans>
          ) : (
            <Trans>The copy has its own count and prints on top of this row.</Trans>
          )}
        </p>
      )}
      {leftOut.length > 0 && (
        <p className="m-0 text-muted">
          <Trans>
            Archived plates are left out of the copy:{' '}
            {leftOut.map((id) => catalog.plate(id)?.name ?? '').join(', ')}.
          </Trans>
        </p>
      )}
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium text-label">
            <Trans>Plates</Trans>
          </span>
          <span className="text-meta text-muted">
            <Trans>Variants make the same parts. On equal terms the one higher up wins.</Trans>
          </span>
        </div>
        <ol className="m-0 flex list-none flex-col p-0">
          {plateIds.map((plateId, index) => {
            const plate = catalog.plate(plateId);
            return (
              <li
                key={plateId}
                className="flex items-center gap-2 border-rule border-t py-1 first:border-t-0"
              >
                <span className="mono w-5 shrink-0 text-faint">{index + 1}.</span>
                <span className="flex min-w-0 grow flex-col">
                  <span className="font-medium">{plate?.name ?? t`A removed plate`}</span>
                  {plate !== undefined && (
                    <span className="text-meta text-muted">
                      {plate.profileName}
                      {plate.printS !== null && ` · ${duration(plate.printS)}`}
                      {parts.map(
                        (partId) => ` · ${plate.yields[partId] ?? 0} × ${catalog.partName(partId)}`,
                      )}
                    </span>
                  )}
                </span>
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={t`Move up`}
                  isDisabled={index === 0}
                  onPress={() => move(index, -1)}
                >
                  <ArrowUp size={16} aria-hidden="true" />
                </Button>
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={t`Move down`}
                  isDisabled={index === plateIds.length - 1}
                  onPress={() => move(index, 1)}
                >
                  <ArrowDown size={16} aria-hidden="true" />
                </Button>
                <Button
                  variant="quietDanger"
                  size="icon"
                  aria-label={t`Remove the variant`}
                  isDisabled={plateIds.length === 1}
                  onPress={() => setPlateIds(plateIds.filter((id) => id !== plateId))}
                >
                  <Close size={16} aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ol>
        {candidates.length > 0 && (
          <Select
            label={plateIds.length === 0 ? t`Plate` : t`Add a variant`}
            layout="stacked"
            labelSize="small"
            placeholder={t`Choose a plate`}
            value=""
            onChange={addPlate}
            options={candidates.map((plate) => ({
              id: plate.id,
              label: `${plate.name} · ${catalog.plate(plate.id)?.profileName ?? ''}`,
            }))}
          />
        )}
        {plateIds.length === 0 && candidates.length === 0 && (
          <p className="m-0 text-muted">
            <Trans>No plate can go here yet. Add a plate to the catalog first.</Trans>
          </p>
        )}
      </div>
      {orderChoices.length > 0 && (
        <ChoiceCards
          label={t`For`}
          value={orderId ?? 'outside'}
          onChange={choose}
          options={[
            {
              id: 'outside',
              label: t`Outside orders`,
              description: t`Its prints count for no order.`,
            },
            ...orderChoices.map((one) => {
              const need = needOf(one, parts[0]);
              const left = need?.left ?? 0;
              const needed = (need?.required ?? 0) + (need?.margin ?? 0);
              const part = catalog.partName(parts[0] ?? '');
              return {
                id: one.id,
                label: t`${one.name} · ${left} of ${needed} left`,
                description: part,
                highlighted: true,
              };
            }),
          ]}
        />
      )}
      {parts.length > 0 && (
        <div className="grid gap-4 border-rule border-t pt-4 desk:grid-cols-2">
          <div className="flex flex-col gap-2">
            <span className="font-medium text-label">
              {fromOrder ? (
                <Trans>Not more than from this queue</Trans>
              ) : (
                <Trans>How many to make</Trans>
              )}
            </span>
            {fromOrder && (
              <span className="text-meta text-muted">
                <Trans>Empty: until the order has them all.</Trans>
              </span>
            )}
            {parts.map((partId) => (
              <NumberField
                key={partId}
                label={catalog.partName(partId)}
                labelSize="small"
                minValue={1}
                maxValue={1_000_000}
                value={targets[partId] ?? Number.NaN}
                onChange={(value) =>
                  setTargets({
                    ...targets,
                    [partId]: Number.isNaN(value) && fromOrder ? null : value,
                  })
                }
                incrementLabel={t`More`}
                decrementLabel={t`Fewer`}
                {...(progress?.[partId] === undefined
                  ? {}
                  : {
                      description: t`Made ${progress[partId].made}, printing ${progress[partId].printing}.`,
                    })}
              />
            ))}
            {split.length > 0 && splitParts !== undefined && (
              <div className="flex flex-col gap-1 text-meta text-muted">
                <span>
                  <Trans>
                    Left to print <span className="mono text-text">{left}</span>, for example:
                  </Trans>
                </span>
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                  {split.map((entry) => (
                    <li key={entry.profileId} className="flex flex-wrap gap-x-1.5">
                      <span className="text-text">{profileName(entry.profileId)}:</span>
                      <span>
                        {entry.plates
                          .map(
                            (plate) => `${plate.count} × «${catalog.plate(plate.id)?.name ?? ''}»`,
                          )
                          .join(' + ')}
                      </span>
                      <span>
                        {entry.parts > left
                          ? t`= ${entry.parts}, ${entry.parts - left} spare, ${duration(entry.printS)}`
                          : t`= ${entry.parts}, ${duration(entry.printS)}`}
                      </span>
                    </li>
                  ))}
                </ul>
                <span>
                  <Trans>Which plates really print is up to the printers that are free.</Trans>
                </span>
              </div>
            )}
          </div>
          <RowColour
            parts={parts}
            rules={rules}
            onChange={setRules}
            catalog={catalog}
            note={
              chosen === undefined ? undefined : (
                <Trans>
                  Copied from the order. A change of the order’s colours reaches this row until
                  someone changes its colours here.
                </Trans>
              )
            }
            orderId={base?.orderId ?? undefined}
            showProblem={triedSave}
          />
        </div>
      )}
      <div className="grid gap-4 border-rule border-t pt-4 desk:grid-cols-2">
        <Select
          label={t`Queue`}
          layout="stacked"
          labelSize="small"
          value={queueId}
          onChange={(id) => {
            setQueueId(id);
            const next = queues.find((candidate) => candidate.id === id) ?? queue;
            setGroupKey(priority(next, catalog, row?.id).at(-1)?.id ?? '');
          }}
          options={queues.map((candidate) => ({ id: candidate.id, label: queueName(candidate) }))}
        />
        <Select
          label={t`Priority`}
          layout="stacked"
          labelSize="small"
          value={groupKey}
          onChange={setGroupKey}
          options={options.map(({ id, label }) => ({ id, label }))}
          description={t`Rows of one group have equal priority: a printer takes whichever fits better.`}
        />
      </div>
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col-reverse gap-2 border-rule border-t pt-4 desk:flex-row desk:justify-end">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={plateIds.length === 0}
          onPress={() => void save()}
        >
          {row === null ? (
            <>
              <Add size={16} aria-hidden="true" />
              {copyOf === undefined ? <Trans>Add print</Trans> : <Trans>Add the copy</Trans>}
            </>
          ) : (
            <Trans>Save</Trans>
          )}
        </Button>
      </div>
    </Modal>
  );
}
