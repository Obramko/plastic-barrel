import { Trans, useLingui } from '@lingui/react/macro';
import { printableVersion } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Radio, RadioGroup } from 'react-aria-components';
import { type PrinterView, useApi } from '../../app/api.ts';
import { printersQuery } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Select } from '../../ui/Select.tsx';
import { Cameras } from '../printer/Cameras.tsx';
import { type Batch, type Plate, platesQuery } from '../production/queries.ts';
import { PrintFlow } from './PrintFlow.tsx';
import { type PlatePrinter, platePrintersQuery } from './queries.ts';
import { useRefusalText } from './refusals.ts';

interface BatchPlate {
  plate: Plate;
  versionId: string;
  /** How many of the parts the batch lacks one print gives. */
  gives: number;
}

/** The plates whose newest printable version gives a part the batch lacks, the most useful first. */
export function platesForBatch(plates: Plate[], batch: Pick<Batch, 'parts'>): BatchPlate[] {
  return plates
    .flatMap((plate): BatchPlate[] => {
      if (plate.archived) return [];
      const version = printableVersion(
        plate.versions.map((entry) => ({ ...entry, createdAt: new Date(entry.createdAt) })),
      );
      if (version === null) return [];
      const gives = batch.parts.reduce(
        (sum, { partId, remaining }) => sum + Math.min(version.yields[partId] ?? 0, remaining),
        0,
      );
      return gives > 0 ? [{ plate, versionId: version.id, gives }] : [];
    })
    .sort((a, b) => b.gives - a.gives || a.plate.name.localeCompare(b.plate.name));
}

function PrinterChoice({
  entry,
  view,
  isDisabled,
}: {
  entry: PlatePrinter;
  view: PrinterView | undefined;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const refusalText = useRefusalText(entry.name);
  const filament = view?.spool?.material ?? null;
  const hurdles: Record<string, string> = {
    needs_check: t`Needs a check`,
    not_cleared: t`The plate is not cleared`,
  };
  const file = entry.onPrinter ? t`The file is on the printer` : t`Gets the file at the start`;
  const line =
    entry.refusals.length > 0
      ? refusalText(entry.refusals[0] ?? '', entry.bedOverrun)
      : entry.hurdles.length > 0
        ? entry.hurdles.map((hurdle) => hurdles[hurdle] ?? hurdle).join(', ')
        : filament === null
          ? file
          : `${file}, ${filament}`;
  return (
    <Radio
      value={entry.id}
      isDisabled={isDisabled}
      className="flex min-h-14 cursor-pointer flex-col justify-center gap-0.5 rounded-control border border-transparent px-3 py-2 outline-brass-hi hover:bg-surface-hover data-[disabled]:cursor-not-allowed data-[selected]:border-brass/60 data-[selected]:bg-brass-tint data-[focus-visible]:outline-2 data-[disabled]:hover:bg-transparent"
    >
      <span className="font-medium">{entry.name}</span>
      <span className="text-meta text-muted">{line}</span>
    </Radio>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-0.5">
      <h3 className="m-0 mt-2 font-semibold text-meta text-muted">{title}</h3>
      {children}
    </section>
  );
}

/**
 * "Print for this batch" (M2b spec 5.1): the plate, the printers that can print it first, then the
 * usual start with this order first.
 */
export function PrintForBatch({
  orderId,
  orderName,
  batch,
  onClose,
}: {
  orderId: string;
  orderName: string;
  batch: Batch;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const number = batch.number;
  const views = useQuery(printersQuery(api)).data ?? [];
  const plates = useQuery(platesQuery(api));
  const choices = platesForBatch(plates.data ?? [], batch);
  const [plateId, setPlateId] = useState<string | null>(null);
  const chosen = choices.find(({ plate }) => plate.id === plateId) ?? choices[0];
  const printers = useQuery({
    ...platePrintersQuery(api, chosen?.plate.id ?? ''),
    enabled: chosen !== undefined,
  });
  const list = printers.data?.printers ?? [];
  const ready = list.filter((entry) => entry.refusals.length === 0 && entry.hurdles.length === 0);
  const waiting = list.filter((entry) => entry.refusals.length === 0 && entry.hurdles.length > 0);
  const refused = list.filter((entry) => entry.refusals.length > 0);
  const [printerId, setPrinterId] = useState<string | null>(null);
  const [going, setGoing] = useState(false);
  const picked =
    [...ready, ...waiting].find((entry) => entry.id === printerId) ?? ready[0] ?? waiting[0];
  const pickedView = views.find((view) => view.id === picked?.id);
  const pickedName = picked?.name ?? '';

  if (going && picked !== undefined && chosen !== undefined) {
    return (
      <PrintFlow
        printerId={picked.id}
        startWithVersion={chosen.versionId}
        orderId={orderId}
        onClose={onClose}
      />
    );
  }

  const row = (entry: PlatePrinter, isDisabled = false) => (
    <PrinterChoice
      key={entry.id}
      entry={entry}
      view={views.find((view) => view.id === entry.id)}
      isDisabled={isDisabled}
    />
  );
  return (
    <Modal
      title={t`Print for batch ${number} of ${orderName}`}
      isOpen
      wide
      onOpenChange={(open) => !open && onClose()}
    >
      <div className="flex flex-col gap-4">
        {plates.isError && (
          <Alert tone="error">
            <Trans>Could not read the plates.</Trans>
          </Alert>
        )}
        {plates.data !== undefined && choices.length === 0 && (
          <Alert tone="warning">
            <Trans>No plate gives what this batch lacks.</Trans>
          </Alert>
        )}
        {chosen !== undefined && (
          <div className="flex flex-wrap-reverse gap-6">
            <div className="flex min-w-0 flex-[2_1_20rem] flex-col gap-3">
              <Select
                label={t`Plate`}
                layout="stacked"
                labelSize="small"
                value={chosen.plate.id}
                onChange={(id) => {
                  setPlateId(id);
                  setPrinterId(null);
                }}
                options={choices.map(({ plate, gives }) => ({
                  id: plate.id,
                  label: t`${plate.name}: gives ${gives} of what the batch lacks`,
                }))}
              />
              <RadioGroup
                aria-label={t`Printer`}
                value={picked?.id ?? null}
                onChange={setPrinterId}
                className="flex flex-col gap-1"
              >
                {ready.length > 0 && (
                  <Group title={t`Can print now`}>{ready.map((entry) => row(entry))}</Group>
                )}
                {waiting.length > 0 && (
                  <Group title={t`After a look at the printer`}>
                    {waiting.map((entry) => row(entry))}
                  </Group>
                )}
                {refused.length > 0 && (
                  <Group title={t`Cannot print it now`}>
                    {refused.map((entry) => row(entry, true))}
                  </Group>
                )}
              </RadioGroup>
            </div>
            {pickedView !== undefined && (
              <div className="flex min-w-0 flex-[1_1_15rem] flex-col gap-3">
                <Cameras printer={pickedView} compact />
                <p className="m-0 text-meta text-muted">
                  <Trans>The next step is the start dialog, with this order first.</Trans>
                </p>
              </div>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button variant="brass" isDisabled={picked === undefined} onPress={() => setGoing(true)}>
            {picked === undefined ? <Trans>Go on</Trans> : <Trans>On to {pickedName}</Trans>}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
