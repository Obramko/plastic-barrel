import { Add, ArrowDown, ArrowUp, Close, Edit } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { useDuration } from '../../app/units.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import {
  BASE_MATERIALS,
  ColourRuleEditor,
  type RuleDraft,
  ruleBody,
  ruleProblem,
} from '../production/ColourRuleEditor.tsx';
import { namedColoursQuery } from '../production/queries.ts';
import type { QueueCatalog } from './catalog.ts';
import { type GroupChoice, groupsOf, QUEUES_KEY, type Queue, type QueueRow } from './queries.ts';
import { useQueueName } from './queueText.ts';
import { rowTitle, useRuleLine } from './RowLine.tsx';
import { splitByProfile } from './split.ts';

/** The choices of the priority list: existing groups and new groups between them (owner, 24 Nov). */
export function usePriorityOptions(): (
  queue: Pick<Queue, 'rows'>,
  catalog: QueueCatalog,
  without?: string,
) => Array<{ id: string; label: string; choice: GroupChoice }> {
  const { t } = useLingui();
  return (queue, catalog, without) => {
    const rows = queue.rows.filter((row) => row.id !== without);
    const groups = groupsOf({ rows });
    const last = Math.max(0, ...queue.rows.map((row) => row.group)) + 1;
    const options: Array<{ id: string; label: string; choice: GroupChoice }> = [];
    groups.forEach(({ group, rows: members }, index) => {
      const shown = index + 1;
      options.push({
        id: `new:${group}`,
        label: index === 0 ? t`New group, first` : t`New group between ${index} and ${shown}`,
        choice: { newAt: group },
      });
      const names = members.map((row) => `«${rowTitle(row, catalog)}»`).join(', ');
      options.push({
        id: `join:${group}`,
        label: t`Group ${shown}, with ${names}`,
        choice: { join: group },
      });
    });
    options.push({
      id: `new:${last}`,
      label: groups.length === 0 ? t`First group` : t`New group, last`,
      choice: { newAt: last },
    });
    return options;
  };
}

/** A rule as a row stores it: the editor's body with its materials always named. */
function stored(rule: RuleDraft) {
  const body = ruleBody(rule);
  return { ...body, materials: body.materials ?? null };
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
  const ruleLine = useRuleLine();
  const priority = usePriorityOptions();
  const named = useQuery(namedColoursQuery(api));
  const [plateIds, setPlateIds] = useState<string[]>(
    row?.plateIds ?? (firstPlateId === undefined ? [] : [firstPlateId]),
  );
  const startParts = partsOf(catalog, row?.plateIds[0] ?? firstPlateId);
  const [targets, setTargets] = useState<Record<string, number>>(
    row?.targets ??
      Object.fromEntries(
        startParts.map((partId) => [
          partId,
          catalog.plate(firstPlateId ?? '')?.yields[partId] ?? 1,
        ]),
      ),
  );
  const [rules, setRules] = useState<Record<string, RuleDraft[]>>(row?.rules ?? {});
  const [editingColour, setEditingColour] = useState(false);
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
  const order = catalog.order(row?.orderId ?? null);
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

  function rolesOf(partId: string) {
    return catalog.parts.find((part) => part.id === partId)?.roles ?? [];
  }

  function draftOf(partId: string, roleId: string): RuleDraft {
    return (
      rules[partId]?.find((rule) => rule.roleId === roleId) ?? {
        roleId,
        materials: null,
        mode: 'any',
        values: [],
        mixing: false,
      }
    );
  }

  async function save() {
    setTriedSave(true);
    const drafts = Object.values(rules).flat();
    if (drafts.some((rule) => ruleProblem(rule) !== null)) return;
    setPending(true);
    setError(null);
    try {
      const body = {
        plateIds,
        targets: Object.fromEntries(parts.map((partId) => [partId, targets[partId] ?? 1])),
        rules: Object.fromEntries(
          Object.entries(rules).map(([partId, list]) => [
            partId,
            list.filter((rule) => rule.mode !== 'any' || rule.materials !== null).map(stored),
          ]),
        ),
      };
      const group = options.find((option) => option.id === groupKey)?.choice ?? { newAt: 1 };
      if (row === null) {
        const { error: failure } = await api.POST('/api/queues/{id}/rows', {
          params: { path: { id: queueId } },
          body: { ...body, group },
        });
        if (failure !== undefined) {
          setError(errorMessage(failure) ?? t`The print was not added.`);
          return;
        }
      } else {
        const { error: failure } = await api.PATCH('/api/queue-rows/{id}', {
          params: { path: { id: row.id } },
          body,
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

  const progress = row?.progress;
  const splitParts = parts[0];
  const left =
    splitParts === undefined
      ? 0
      : Math.max(
          0,
          (targets[splitParts] ?? 0) -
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
      title={t`Print in the queue`}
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
          {order.deadline !== null &&
            ` · ${t`due ${dates.format(new Date(order.deadline), { day: 'numeric', month: 'short' })}`}`}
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
      {parts.length > 0 && (
        <div className="grid gap-4 border-rule border-t pt-4 desk:grid-cols-2">
          <div className="flex flex-col gap-2">
            <span className="font-medium text-label">
              <Trans>How many to make</Trans>
            </span>
            {parts.map((partId) => (
              <NumberField
                key={partId}
                label={catalog.partName(partId)}
                labelSize="small"
                minValue={1}
                maxValue={1_000_000}
                value={targets[partId] ?? 1}
                onChange={(value) => setTargets({ ...targets, [partId]: value })}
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
          <div className="flex flex-col gap-1.5">
            <span className="font-medium text-label">
              <Trans>Colour</Trans>
            </span>
            {!editingColour ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {ruleLine(
                    {
                      rules: Object.fromEntries(
                        Object.entries(rules).map(([partId, list]) => [partId, list.map(stored)]),
                      ),
                    },
                    catalog,
                  )}
                  {order !== undefined && (
                    <span className="block text-meta text-muted">
                      <Trans>
                        Copied from the order; a later change of the order does not change it.
                      </Trans>
                    </span>
                  )}
                </span>
                <Button onPress={() => setEditingColour(true)}>
                  <Edit size={16} aria-hidden="true" />
                  <Trans>Change</Trans>
                </Button>
              </div>
            ) : (
              parts.flatMap((partId) =>
                rolesOf(partId).map((role) => (
                  <ColourRuleEditor
                    key={`${partId}-${role.id}`}
                    title={
                      role.name === ''
                        ? catalog.partName(partId)
                        : `${catalog.partName(partId)}, ${role.name}`
                    }
                    rule={draftOf(partId, role.id)}
                    onChange={(rule) =>
                      setRules({
                        ...rules,
                        [partId]: [
                          ...(rules[partId] ?? []).filter((other) => other.roleId !== role.id),
                          rule,
                        ],
                      })
                    }
                    materials={BASE_MATERIALS}
                    named={named.data ?? []}
                    distance={{ value: 5, farm: 5, touched: false, onChange: () => {} }}
                    orderId={row?.orderId ?? undefined}
                    showProblem={triedSave}
                    plain
                  />
                )),
              )
            )}
          </div>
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
              <Trans>Add print</Trans>
            </>
          ) : (
            <Trans>Save</Trans>
          )}
        </Button>
      </div>
    </Modal>
  );
}
