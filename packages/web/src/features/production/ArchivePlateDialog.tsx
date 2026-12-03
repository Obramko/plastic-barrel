import { Archive } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDuration } from '../../app/units.ts';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Select } from '../../ui/Select.tsx';
import { type QueueCatalog, useQueueCatalog } from '../queues/catalog.ts';
import { progressWhole } from '../queues/progress.ts';
import { useQueueName } from '../queues/queueText.ts';
import { RowVariants } from '../queues/RowLine.tsx';
import { type Plate, QUEUES_KEY } from './queries.ts';

/** The parts a plate makes by its printable version, sorted, as rows compare them. */
function partsOf(catalog: QueueCatalog, plateId: string): string[] {
  return Object.entries(catalog.plate(plateId)?.yields ?? {})
    .filter(([, count]) => count > 0)
    .map(([partId]) => partId)
    .sort();
}

/**
 * The plates that can take an archived plate's place in its rows: not archived, not a service
 * plate, making the same parts, the plate's own printer profile first, any other after it.
 */
export function replacementsFor(plate: Plate, catalog: QueueCatalog): Plate[] {
  const parts = partsOf(catalog, plate.id).join();
  const profile = (candidate: Plate) => catalog.plate(candidate.id)?.profileName ?? '';
  return catalog.plates
    .filter(
      (candidate) =>
        candidate.id !== plate.id &&
        !candidate.archived &&
        !candidate.service &&
        parts !== '' &&
        partsOf(catalog, candidate.id).join() === parts,
    )
    .sort(
      (a, b) =>
        Number(b.printerProfileId === plate.printerProfileId) -
          Number(a.printerProfileId === plate.printerProfileId) ||
        profile(a).localeCompare(profile(b)) ||
        a.name.localeCompare(b.name),
    );
}

/**
 * Archiving a plate that queue rows print (scheduler rethink, archiving a plate): lists the rows
 * and asks whether the plate leaves them or another plate takes its place. A row left with no
 * plate leaves its queue.
 */
export function ArchivePlateDialog({
  plate,
  onClose,
  onArchived,
}: {
  plate: Plate;
  onClose: () => void;
  onArchived: (plate: Plate) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const catalog = useQueueCatalog();
  const queueName = useQueueName();
  const duration = useDuration();
  const rows = useQuery({
    queryKey: ['plates', plate.id, 'rows'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/plates/{id}/rows', {
        params: { path: { id: plate.id } },
      });
      if (data === undefined) throw new Error(errorMessage(error) ?? 'rows');
      return data;
    },
  });
  const [action, setAction] = useState<'remove' | 'replace'>('remove');
  const candidates = catalog.loading ? [] : replacementsFor(plate, catalog);
  const [chosen, setChosen] = useState<string | null>(null);
  const replacement = chosen ?? candidates[0]?.id ?? null;
  const replacing = action === 'replace' && candidates.length > 0;
  const name = plate.name;
  const list = rows.data ?? [];

  async function archive(): Promise<string | null> {
    const { data, error } = await api.PATCH('/api/plates/{id}', {
      params: { path: { id: plate.id } },
      body: {
        archived: true,
        rows:
          replacing && replacement !== null
            ? { action: 'replace', plateId: replacement }
            : { action: 'remove' },
      },
    });
    if (data === undefined) return errorMessage(error) ?? t`The plate was not archived.`;
    onArchived(data);
    void queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
    return null;
  }

  const option = (candidate: Plate) => {
    const facts = catalog.plate(candidate.id);
    const time = facts?.printS == null ? '' : ` · ${duration(facts.printS)}`;
    return { id: candidate.id, label: `${candidate.name} · ${facts?.profileName ?? ''}${time}` };
  };

  return (
    <ConfirmDialog
      isOpen
      tone="brass"
      confirmIcon={Archive}
      title={t`Archive ${name}?`}
      confirmLabel={t({ message: 'Archive', context: 'confirm a plate' })}
      isConfirmDisabled={rows.data === undefined || catalog.loading}
      onClose={onClose}
      onConfirm={archive}
    >
      <div className="flex flex-col gap-3">
        {rows.data === undefined ? (
          <p className="m-0" role={rows.isError ? 'alert' : 'status'}>
            {rows.isError ? (
              <Trans>Could not load the queue rows of this plate.</Trans>
            ) : (
              <Trans>Loading the queue rows of this plate…</Trans>
            )}
          </p>
        ) : (
          <>
            <p className="m-0">
              {plural(list.length, {
                one: 'An archived plate does not print. One queue row prints this one:',
                other: 'An archived plate does not print. # queue rows print this one:',
              })}
            </p>
            <ul className="m-0 flex list-none flex-col divide-y divide-rule border-rule border-y p-0">
              {list.map(({ row, queue, ownerName }) => {
                const order = catalog.order(row.orderId);
                const parts = Object.values(row.progress);
                const left = parts.reduce((sum, part) => sum + part.left, 0);
                const target = parts.reduce((sum, part) => sum + progressWhole(part), 0);
                const where = `${queueName(queue)}, ${ownerName}`;
                const empty = row.plateIds.every((id) => id === plate.id) && !replacing;
                return (
                  <li key={row.id} className="flex flex-col gap-1 py-3">
                    <span className="font-medium text-text">
                      {Object.keys(row.targets)
                        .map((partId) => catalog.partName(partId))
                        .join(', ')}{' '}
                      <span className="font-normal text-muted">· {where}</span>
                    </span>
                    <span className="text-meta">
                      {order !== undefined && <>{t`Order ${order.name}`} · </>}
                      {row.done ? (
                        <Trans>done</Trans>
                      ) : (
                        <Trans>
                          {left} left of {target}
                        </Trans>
                      )}
                    </span>
                    <RowVariants plateIds={row.plateIds} catalog={catalog} marked={plate.id} />
                    {empty && (
                      <p className="m-0 text-meta text-text">
                        <Trans>No other plate: the row leaves the queue.</Trans>
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            {candidates.length === 0 ? (
              <p className="m-0">
                <Trans>No other plate makes these parts, so the plate leaves its rows.</Trans>
              </p>
            ) : (
              <>
                <ChoiceCards
                  label={t`What the rows do`}
                  value={action}
                  onChange={setAction}
                  options={[
                    {
                      id: 'remove',
                      label: t`Remove it from the rows`,
                      description: t`The rows print their other plates.`,
                    },
                    {
                      id: 'replace',
                      label: t`Replace it with another plate`,
                      description: t`The new plate takes its place in each row.`,
                    },
                  ]}
                />
                {replacing && (
                  <Select
                    layout="stacked"
                    label={t`Plate`}
                    options={candidates.map(option)}
                    value={replacement ?? ''}
                    onChange={setChosen}
                  />
                )}
              </>
            )}
          </>
        )}
      </div>
    </ConfirmDialog>
  );
}
