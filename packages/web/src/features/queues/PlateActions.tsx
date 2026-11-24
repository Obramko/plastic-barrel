import { ChevronDown } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import type { PrinterView } from '../../app/api.ts';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDuration } from '../../app/units.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { useQueueCatalog } from './catalog.ts';
import { printerQueuesQuery, QUEUES_KEY, type Queue } from './queries.ts';
import { useQueueName } from './queueText.ts';
import { usePriorityOptions } from './RowDialog.tsx';

const MENU_ITEM =
  'flex min-h-11 cursor-pointer flex-col justify-center rounded-control px-3 py-1.5 text-text outline-none data-[focused]:bg-surface-hover';

/** A plate as the actions need it: what one print gives and how long it takes. */
export interface PlateToQueue {
  plateId: string;
  plateName: string;
  printS: number | null;
  parts: Array<{ partId: string; name: string; count: number }>;
}

/** Where a plate goes: a queue, and whether it goes first as "Next". */
interface Destination {
  queue: Queue;
  next: boolean;
}

/**
 * The confirmation of a plate action (owner, 24 November): where the plate goes, how many plates in
 * plates with the parts and the time under it, and a priority for a queue with groups. The row stores
 * parts.
 */
function PlateToQueueDialog({
  plate,
  destination,
  printer,
  onClose,
}: {
  plate: PlateToQueue;
  destination: Destination;
  printer: PrinterView;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const duration = useDuration();
  const queueName = useQueueName();
  const catalog = useQueueCatalog();
  const priority = usePriorityOptions();
  const [plates, setPlates] = useState(1);
  const options = priority(destination.queue, catalog);
  const [groupKey, setGroupKey] = useState(
    destination.next ? (options[0]?.id ?? '') : (options.at(-1)?.id ?? ''),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const manual = destination.queue.preset === 'manual';
  const where = manual
    ? destination.queue.owner.kind === 'printer'
      ? t`${printer.name}’s Manual queue, first: it prints when ${printer.name} is free.`
      : t`The Manual queue of ${printer.location.name}, first: the first free printer there takes it.`
    : t`${queueName(destination.queue)}, ${destination.queue.owner.kind === 'printer' ? printer.name : printer.location.name}`;
  const parts = plate.parts.map((part) => `${part.count * plates} × ${part.name}`).join(', ');

  async function save() {
    setPending(true);
    setError(null);
    try {
      const group = manual
        ? { newAt: 1 }
        : (options.find((option) => option.id === groupKey)?.choice ?? { newAt: 1 });
      const { error: failure } = await api.POST('/api/queues/{id}/rows', {
        params: { path: { id: destination.queue.id } },
        body: {
          plateIds: [plate.plateId],
          targets: Object.fromEntries(
            plate.parts.map((part) => [part.partId, part.count * plates]),
          ),
          rules: {},
          group,
        },
      });
      if (failure !== undefined) {
        setError(errorMessage(failure) ?? t`The plate was not put into the queue.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
      onClose();
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      title={destination.next ? t`Put next` : t`Put into a queue`}
      isOpen
      onOpenChange={(open) => !open && onClose()}
    >
      <div className="flex flex-col">
        <span className="font-medium text-label">{plate.plateName}</span>
        <span className="text-meta text-muted">
          {plate.parts.map((part) => `${part.count} × ${part.name}`).join(', ')}
          {plate.printS !== null && ` · ${duration(plate.printS)}`}
        </span>
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="text-meta text-muted">
          <Trans>Where</Trans>
        </span>
        <span>{where}</span>
      </div>
      <NumberField
        label={t`Plates`}
        labelSize="small"
        minValue={1}
        maxValue={100}
        value={plates}
        onChange={setPlates}
        incrementLabel={t`More`}
        decrementLabel={t`Fewer`}
        description={plate.printS === null ? parts : `${parts}, ${duration(plate.printS * plates)}`}
      />
      {!manual && (
        <Select
          label={t`Priority`}
          layout="stacked"
          labelSize="small"
          value={groupKey}
          onChange={setGroupKey}
          options={options.map(({ id, label }) => ({ id, label }))}
        />
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col-reverse gap-2 border-rule border-t pt-4 desk:flex-row desk:justify-end">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button variant="brass" isPending={pending} onPress={() => void save()}>
          {destination.next ? <Trans>Put next</Trans> : <Trans>Put into the queue</Trans>}
        </Button>
      </div>
    </Modal>
  );
}

/**
 * The actions on a plate row of the Print tab (owner, 24 November): "Print" on a free printer or
 * "Next" on a busy one, and "Into a queue" for the location's Manual queue, the printer's own queues
 * and the location's queues. Each asks first.
 */
export function PlateActions({
  printer,
  plate,
  canQueue,
  onPrint,
}: {
  printer: PrinterView;
  plate: PlateToQueue;
  canQueue: boolean;
  onPrint: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queueName = useQueueName();
  const walk = useQuery({ ...printerQueuesQuery(api, printer.id), enabled: canQueue });
  const [destination, setDestination] = useState<Destination | null>(null);
  const free = printer.state === 'idle';
  const own = walk.data?.own ?? [];
  const location = walk.data?.location ?? [];
  const ownManual = own.find((queue) => queue.preset === 'manual');
  const locationManual = location.find((queue) => queue.preset === 'manual');
  const choices: Array<{ key: string; queue: Queue; label: string; line: string; next: boolean }> =
    [
      ...(locationManual === undefined
        ? []
        : [
            {
              key: locationManual.id,
              queue: locationManual,
              label: t`Next on any free printer`,
              line: t`Manual queue of ${printer.location.name}`,
              next: true,
            },
          ]),
      ...own
        .filter((queue) => queue.preset !== 'manual')
        .map((queue) => ({
          key: queue.id,
          queue,
          label: `${printer.name}: ${queueName(queue)}`,
          line: t`its own queue`,
          next: false,
        })),
      ...location
        .filter((queue) => queue.preset !== 'manual')
        .map((queue) => ({
          key: queue.id,
          queue,
          label: `${printer.location.name}: ${queueName(queue)}`,
          line: '',
          next: false,
        })),
    ];
  return (
    <span className="flex w-full gap-2 desk:w-auto">
      {free ? (
        <Button className="grow desk:grow-0" onPress={onPrint}>
          <Trans>Print</Trans>
        </Button>
      ) : (
        canQueue &&
        ownManual !== undefined && (
          <Button
            className="grow desk:grow-0"
            onPress={() => setDestination({ queue: ownManual, next: true })}
          >
            <Trans context="put a plate next">Next</Trans>
          </Button>
        )
      )}
      {canQueue && choices.length > 0 && (
        <MenuTrigger>
          <Button className="grow desk:grow-0">
            <Trans>Into a queue</Trans>
            <ChevronDown size={16} aria-hidden="true" />
          </Button>
          <Popover
            placement="bottom end"
            className="surface min-w-(--trigger-width) p-1 shadow-surface"
          >
            <Menu
              className="outline-none"
              onAction={(key) => {
                const choice = choices.find((entry) => entry.key === key);
                if (choice !== undefined)
                  setDestination({ queue: choice.queue, next: choice.next });
              }}
            >
              {choices.map((choice) => (
                <MenuItem
                  key={choice.key}
                  id={choice.key}
                  textValue={choice.label}
                  className={MENU_ITEM}
                >
                  <span>{choice.label}</span>
                  {choice.line !== '' && (
                    <span className="text-meta text-muted">{choice.line}</span>
                  )}
                </MenuItem>
              ))}
            </Menu>
          </Popover>
        </MenuTrigger>
      )}
      {destination !== null && (
        <PlateToQueueDialog
          plate={plate}
          destination={destination}
          printer={printer}
          onClose={() => setDestination(null)}
        />
      )}
    </span>
  );
}
