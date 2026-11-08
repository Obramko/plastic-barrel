import { ArrowRight } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useId, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Section } from '../../ui/Section.tsx';
import { usePermissionLabel } from '../access/permissions.ts';
import { customersQuery } from '../production/queries.ts';
import { runSave, type SaveState, SettingsForm } from '../settings/SettingsForm.tsx';
import {
  type PartsOrder,
  QUEUES_KEY,
  type Queue,
  queuesOfPrinter,
  queuesQuery,
  sameIds,
} from './queries.ts';

/** The two orders of parts a queue can have, as the screens name them. */
export function usePartsOrderNames(): Record<PartsOrder, string> {
  const { t } = useLingui();
  return { balanced_kits: t`Balanced kits`, part_by_part: t`Part by part` };
}

/**
 * The line under a queue's name: its order of parts, optionally how many printers serve it, and its
 * customer, such as "Part by part · 2 printers · customer Cat Café".
 */
export function useQueueLine(): (queue: Queue, options?: { printers?: boolean }) => string {
  const { t } = useLingui();
  const api = useApi();
  const customers = useQuery(customersQuery(api)).data;
  const partsOrder = usePartsOrderNames();
  return (queue, options = {}) => {
    const customer = customers?.find((candidate) => candidate.id === queue.customerId)?.name;
    const count = queue.printerIds.length;
    return [
      partsOrder[queue.partsOrder],
      ...(options.printers === true
        ? [t({ message: plural(count, { one: '# printer', other: '# printers' }) })]
        : []),
      ...(customer === undefined ? [] : [t`customer ${customer}`]),
    ].join(' · ');
  };
}

export interface CheckRowProps {
  name: string;
  /** A quiet line under the name. */
  detail?: ReactNode;
  /** On the right of the name, such as the other queues a printer is in. */
  aside?: ReactNode;
  isSelected: boolean;
  onChange: (selected: boolean) => void;
  isDisabled?: boolean;
}

/** One row of a list of ticks, between hairlines: a name, a line under it and a note on the right. */
export function CheckRow({
  name,
  detail,
  aside,
  isSelected,
  onChange,
  isDisabled = false,
}: CheckRowProps) {
  const detailId = useId();
  return (
    <li className="border-rule border-t last:border-b">
      <Checkbox
        aria-label={name}
        {...(detail === undefined ? {} : { 'aria-describedby': detailId })}
        isSelected={isSelected}
        isDisabled={isDisabled}
        onChange={onChange}
        className="w-full py-1.5"
      >
        <span className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-3">
          <span className="flex min-w-0 flex-col">
            <span className="font-medium">{name}</span>
            {detail !== undefined && (
              <span id={detailId} className="text-meta text-muted">
                {detail}
              </span>
            )}
          </span>
          {aside}
        </span>
      </Checkbox>
    </li>
  );
}

export interface QueueChoicesProps {
  queues: readonly Queue[];
  /** The ids of the ticked queues. */
  value: readonly string[];
  onChange: (ids: string[]) => void;
  isDisabled?: boolean;
  /** Names the list for assistive technology; the heading above it already says it. */
  label: string;
}

/** Every queue in priority order with a tick: "1 · Main", then its order of parts and printers. */
export function QueueChoices({
  queues,
  value,
  onChange,
  isDisabled = false,
  label,
}: QueueChoicesProps) {
  const line = useQueueLine();
  return (
    <ul aria-label={label} className="m-0 list-none p-0">
      {queues.map((queue, index) => (
        <CheckRow
          key={queue.id}
          name={`${index + 1} · ${queue.name}`}
          detail={line(queue, { printers: true })}
          isSelected={value.includes(queue.id)}
          isDisabled={isDisabled}
          onChange={(on) =>
            onChange(
              queues
                .filter((other) => (other.id === queue.id ? on : value.includes(other.id)))
                .map((other) => other.id),
            )
          }
        />
      ))}
    </ul>
  );
}

/**
 * The queues one printer serves (`PUT /api/printers/{id}/queues`, `queues.manage`): the same ticks as
 * the queue's own dialog, seen from the printer. Without the permission the ticks show and stay.
 */
export function PrinterQueues({
  printerId,
  printerName,
}: {
  printerId: string;
  printerName: string;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'queues.manage');
  const permission = usePermissionLabel()('queues.manage').label;
  const queues = useQuery(queuesQuery(api));
  const [draft, setDraft] = useState<string[] | null>(null);
  const [state, setState] = useState<SaveState>('idle');

  const list = queues.data;
  const stored = list === undefined ? [] : queuesOfPrinter(list, printerId).map(({ id }) => id);
  const chosen = draft ?? stored;

  async function save(): Promise<boolean> {
    setState('pending');
    const result = await runSave(async () => {
      const { data, error } = await api.PUT('/api/printers/{id}/queues', {
        params: { path: { id: printerId } },
        body: { queueIds: chosen },
      });
      if (data === undefined) return { ok: false, error: errorMessage(error) };
      await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
      setDraft(null);
      return { ok: true };
    });
    setState(result);
    return result === 'saved';
  }

  const choices =
    list === undefined ? (
      <p role={queues.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {queues.isError ? (
          <Trans>Could not load the queues.</Trans>
        ) : (
          <Trans>Loading the queues…</Trans>
        )}
      </p>
    ) : (
      <QueueChoices
        label={t`Queues of ${printerName}`}
        queues={list}
        value={chosen}
        isDisabled={!manage}
        onChange={(ids) => {
          setDraft(ids);
          setState('idle');
        }}
      />
    );
  const order = (
    <Link
      to="/queues"
      className="inline-flex min-h-11 items-center gap-1.5 self-start font-medium text-brass-hi no-underline hover:underline"
    >
      <Trans>Order of the queues</Trans>
      <ArrowRight size={16} aria-hidden="true" />
    </Link>
  );

  return (
    <Section title={t`Queues`} divider={false}>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          {printerName} takes work from the ticked queues, the top one first. In no queue, it prints
          only when someone starts it.
        </Trans>
      </p>
      {manage && list !== undefined ? (
        <SettingsForm
          label={t`Queues of ${printerName}`}
          submitLabel={t`Save`}
          state={state}
          isDirty={draft !== null && !sameIds(draft, stored)}
          onSave={save}
        >
          {choices}
          {order}
        </SettingsForm>
      ) : (
        <>
          {choices}
          {list !== undefined && order}
          {list !== undefined && (
            <p className="m-0 max-w-prose text-muted">
              <Trans>Changing the queues needs the “{permission}” permission.</Trans>
            </p>
          )}
        </>
      )}
    </Section>
  );
}
