import { TrashCan } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { differs, useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { formatCell } from '../farm/position.ts';
import { customersQuery, ORDERS_KEY, ordersQuery, type Queue } from '../production/queries.ts';
import { CheckRow } from './QueueServing.tsx';
import { orderCount, type PartsOrder, QUEUES_KEY, sameIds } from './queries.ts';

const NO_CUSTOMER = 'none';

/** "Cat tower · B2": where a printer stands, or its location when it has no place. */
function whereIs(printer: PrinterView): string {
  const { place, location } = printer;
  return place === null ? location.name : `${place.name} · ${formatCell(place)}`;
}

function QueueForm({
  target,
  queues,
  onDone,
  onDelete,
}: {
  /** The queue being changed, or null for a new one. */
  target: Queue | null;
  queues: readonly Queue[];
  onDone: () => void;
  onDelete: (queue: Queue) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const printers = useQuery(printersQuery(api));
  const customers = useQuery(customersQuery(api));
  /** A queue this form added: when a later step fails, saving again changes it instead of adding. */
  const [created, setCreated] = useState<Queue | null>(null);
  const existing = target ?? created;
  const [name, setName] = useState(target?.name ?? '');
  const [partsOrder, setPartsOrder] = useState<PartsOrder>(target?.partsOrder ?? 'balanced_kits');
  const [customerId, setCustomerId] = useState(target?.customerId ?? NO_CUSTOMER);
  const [printerIds, setPrinterIds] = useState<string[]>(target?.printerIds ?? []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({
    isDirty: differs(
      { name, partsOrder, customerId, printerIds: [...printerIds].sort() },
      {
        name: target?.name ?? '',
        partsOrder: target?.partsOrder ?? 'balanced_kits',
        customerId: target?.customerId ?? NO_CUSTOMER,
        printerIds: [...(target?.printerIds ?? [])].sort(),
      },
    ),
    onSave: save,
    formRef,
  });

  /** Adds or changes the queue, then its printers; resolves to whether the server took everything. */
  async function save(): Promise<boolean> {
    setPending(true);
    setError(null);
    try {
      let queue = existing;
      const fields = {
        name: name.trim(),
        partsOrder,
        customerId: customerId === NO_CUSTOMER ? null : customerId,
      };
      if (queue === null) {
        const { data, error: refused } = await api.POST('/api/queues', { body: fields });
        if (data === undefined) {
          setError(
            errorMessage(refused) ?? t`The server did not take the queue. Check the fields.`,
          );
          return false;
        }
        queue = data;
        setCreated(data);
      } else {
        const changes = {
          ...(fields.name === queue.name ? {} : { name: fields.name }),
          ...(fields.partsOrder === queue.partsOrder ? {} : { partsOrder: fields.partsOrder }),
          ...(fields.customerId === queue.customerId ? {} : { customerId: fields.customerId }),
        };
        if (Object.keys(changes).length > 0) {
          const { data, error: refused } = await api.PATCH('/api/queues/{id}', {
            params: { path: { id: queue.id } },
            body: changes,
          });
          if (data === undefined) {
            setError(
              errorMessage(refused) ?? t`The server did not take the queue. Check the fields.`,
            );
            return false;
          }
          queue = data;
        }
      }
      if (!sameIds(printerIds, queue.printerIds)) {
        const { data, error: refused } = await api.PUT('/api/queues/{id}/printers', {
          params: { path: { id: queue.id } },
          body: { printerIds },
        });
        if (data === undefined) {
          await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
          setError(errorMessage(refused) ?? t`The server did not set the printers of the queue.`);
          return false;
        }
      }
      await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
      return true;
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
      return false;
    } finally {
      setPending(false);
    }
  }

  const others = (printerId: string) =>
    queues.filter((queue) => queue.id !== existing?.id && queue.printerIds.includes(printerId));
  const alsoIn = (printer: PrinterView) => {
    const names = others(printer.id).map((queue) => queue.name);
    if (names.length > 0) {
      const list = names.join(', ');
      return (
        <span className="text-meta text-muted">
          {t({
            message: plural(names.length, { one: `also in ${list}`, other: `also in ${list}` }),
          })}
        </span>
      );
    }
    if (printerIds.includes(printer.id)) return null;
    return <span className="text-check text-meta">{t`in no queue`}</span>;
  };
  const customerOptions = [
    { id: NO_CUSTOMER, label: t`No customer` },
    ...(customers.data ?? [])
      .filter((customer) => !customer.archived || customer.id === customerId)
      .map((customer) => ({ id: customer.id, label: customer.name })),
  ];
  const onlyQueue = queues.length <= 1;

  return (
    <>
      <Form
        ref={formRef}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save().then((saved) => saved && onDone());
        }}
      >
        <TextField
          label={t`Name`}
          name="name"
          isRequired
          autoFocus
          maxLength={100}
          value={name}
          onChange={setName}
          validate={(value) => (value.trim() === '' ? t`Give the queue a name.` : null)}
        />
        <FieldGroup legend={t`Order of parts`}>
          <ChoiceCards<PartsOrder>
            label={t`Order of parts`}
            labelHidden
            value={partsOrder}
            onChange={setPartsOrder}
            options={[
              {
                id: 'balanced_kits',
                label: t`Balanced kits`,
                description: t`Prints first the part that whole kits lack most, so kits get ready together.`,
              },
              {
                id: 'part_by_part',
                label: t`Part by part`,
                description: t`Prints all of one part, then the next one.`,
              },
            ]}
          />
        </FieldGroup>
        <Select
          label={t`Customer`}
          layout="stacked"
          options={customerOptions}
          value={customerId}
          onChange={setCustomerId}
          description={t`Optional. A new order for this customer offers this queue first.`}
        />
        {printers.data !== undefined && (
          <FieldGroup
            legend={t`Printers`}
            description={t`They take work from this queue. A printer can serve several queues.`}
          >
            <ul aria-label={t`Printers of the queue`} className="m-0 list-none p-0">
              {printers.data.map((printer) => (
                <CheckRow
                  key={printer.id}
                  name={printer.name}
                  detail={whereIs(printer)}
                  aside={alsoIn(printer)}
                  isSelected={printerIds.includes(printer.id)}
                  onChange={(on) =>
                    setPrinterIds(
                      on
                        ? [...printerIds, printer.id]
                        : printerIds.filter((id) => id !== printer.id),
                    )
                  }
                />
              ))}
            </ul>
          </FieldGroup>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {existing !== null && (
            <div className="flex flex-col items-start gap-1">
              <Button
                variant="danger"
                isDisabled={onlyQueue}
                {...(onlyQueue ? { 'aria-describedby': 'queue-delete-reason' } : {})}
                onPress={() => onDelete(existing)}
              >
                <TrashCan size={16} aria-hidden="true" />
                <Trans>Delete queue</Trans>
              </Button>
              {onlyQueue && (
                <span id="queue-delete-reason" className="text-meta text-muted">
                  <Trans>The last queue cannot be deleted.</Trans>
                </span>
              )}
            </div>
          )}
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            <Button variant="quiet" onPress={() => unsaved.confirmLeave(onDone)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" variant="brass" isPending={pending}>
              {existing === null ? <Trans>Add queue</Trans> : <Trans>Save</Trans>}
            </Button>
          </div>
        </div>
      </Form>
      {unsaved.dialog}
    </>
  );
}

export interface QueueDialogProps {
  /** The queue to change, `'new'` for a new one, or null while the dialog is closed. */
  target: Queue | 'new' | null;
  queues: readonly Queue[];
  onClose: () => void;
  /** The person chose to delete the queue; the page closes this dialog and asks about the orders. */
  onDelete: (queue: Queue) => void;
}

/**
 * Adds a queue or changes one: name, order of parts, customer and the printers that serve it
 * (`queues.manage`). Deleting starts from here and goes on in `DeleteQueueDialog`.
 */
export function QueueDialog({ target, queues, onClose, onDelete }: QueueDialogProps) {
  const { t } = useLingui();
  const name = target === null || target === 'new' ? '' : target.name;
  return (
    <Modal
      title={target === 'new' ? t`New queue` : t`Change ${name}`}
      isOpen={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {target !== null && (
        <QueueForm
          key={target === 'new' ? 'new' : target.id}
          target={target === 'new' ? null : target}
          queues={queues}
          onDone={onClose}
          onDelete={onDelete}
        />
      )}
    </Modal>
  );
}

/** "Luna and Socks": the names as a sentence part, in the app language. */
function useNames(): (names: readonly string[]) => string {
  const { i18n } = useLingui();
  return (names) => new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(names);
}

/**
 * Asks which queue takes the orders of the queue being deleted, finished ones included, and names
 * the printers that stop serving it and the ones left in no queue (spec 3.3).
 */
export function DeleteQueueDialog({
  queue,
  queues,
  onClose,
}: {
  queue: Queue;
  queues: readonly Queue[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const names = useNames();
  const me = useMe().data;
  // Without orders.view the dialog leaves out how many orders move (spec 6.2c).
  const orders = useQuery({
    ...ordersQuery(api),
    enabled: me != null && can(me, 'orders.view'),
  }).data;
  const printers = useQuery(printersQuery(api)).data;
  const others = queues.filter((candidate) => candidate.id !== queue.id);
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const target = others.find((candidate) => candidate.id === moveTo)?.id ?? others[0]?.id ?? '';
  const count = orders === undefined ? null : orderCount(orders, queue.id);

  const stopping = (printers ?? []).filter((printer) => queue.printerIds.includes(printer.id));
  // A printer that no other queue lists is left with none.
  const left = stopping.filter(
    (printer) => !others.some((candidate) => candidate.printerIds.includes(printer.id)),
  );
  const stoppingNames = names(stopping.map((printer) => printer.name));
  const leftNames = names(left.map((printer) => printer.name));
  const queueName = queue.name;

  async function remove(): Promise<string | null> {
    const { error } = await api.DELETE('/api/queues/{id}', {
      params: { path: { id: queue.id }, query: { moveTo: target } },
    });
    if (error !== undefined) {
      return errorMessage(error) ?? t`The server did not delete the queue.`;
    }
    await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
    void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
    return null;
  }

  return (
    <ConfirmDialog
      title={t`Delete the queue ${queueName}?`}
      isOpen
      onClose={onClose}
      confirmLabel={t`Delete queue`}
      confirmIcon={TrashCan}
      isConfirmDisabled={target === ''}
      onConfirm={remove}
    >
      <div className="flex flex-col gap-4">
        <p className="m-0">
          {count === null
            ? t`Its orders, finished ones included, move to the queue you choose here.`
            : t({
                message: plural(count, {
                  0: 'It has no orders.',
                  one: 'Its # order, finished ones included, moves to the queue you choose here.',
                  other: 'Its # orders, finished ones included, move to the queue you choose here.',
                }),
              })}
        </p>
        <Select
          label={t`Move the orders to`}
          layout="stacked"
          options={others.map((candidate) => ({ id: candidate.id, label: candidate.name }))}
          value={target}
          onChange={setMoveTo}
        />
        {stopping.length > 0 && (
          <p className="m-0">
            {t({
              message: plural(stopping.length, {
                one: `${stoppingNames} stops serving it.`,
                other: `${stoppingNames} stop serving it.`,
              }),
            })}
            {left.length > 0 && (
              <>
                {' '}
                {t({
                  message: plural(left.length, {
                    one: `${leftNames} then serves no queue and prints only when someone starts it.`,
                    other: `${leftNames} then serve no queue and print only when someone starts them.`,
                  }),
                })}
              </>
            )}
          </p>
        )}
      </div>
    </ConfirmDialog>
  );
}
