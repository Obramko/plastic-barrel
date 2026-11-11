import { Trans, useLingui } from '@lingui/react/macro';
import { printableVersion } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Radio, RadioGroup } from 'react-aria-components';
import { type PrinterView, useApi } from '../../app/api.ts';
import { printersQuery } from '../../app/printers.ts';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Select } from '../../ui/Select.tsx';
import { Cameras } from '../printer/Cameras.tsx';
import type { Plate } from '../production/queries.ts';
import { PrintFlow } from './PrintFlow.tsx';
import { type PlatePrinter, platePrintersQuery } from './queries.ts';
import { useRefusalText } from './refusals.ts';

/** A plate a person may print, with the version a start would use. */
export interface PlateChoice {
  plateId: string;
  versionId: string;
  /** The plate as the field lists it, such as its name and what one print gives. */
  label: string;
}

/** The version a new start of the plate uses: its newest printable one, or none. */
export function versionToPrint(plate: Plate) {
  return printableVersion(
    plate.versions.map((entry) => ({ ...entry, createdAt: new Date(entry.createdAt) })),
  );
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

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-0.5">
      <h3 className="m-0 mt-2 font-semibold text-meta text-muted">{title}</h3>
      {children}
    </section>
  );
}

export interface PrinterChooserProps {
  title: string;
  /** The plates to choose from, in the order the field lists them. */
  plates: readonly PlateChoice[];
  /** The plate chosen first; the first of `plates` without it. */
  plateId?: string | undefined;
  /** Hides the plate field, for a chooser that only ever prints one plate. */
  plateFixed?: boolean;
  /** Puts this order first in the start dialog that follows. */
  orderId?: string | undefined;
  /** Shown above the choice, such as why there is no plate to choose. */
  notice?: ReactNode;
  onClose: () => void;
}

/**
 * A plate, then the printers that can print it first, each with why it can or cannot, and the
 * picked printer's camera; then the usual start (M2b spec 5.1).
 */
export function PrinterChooser({
  title,
  plates,
  plateId: firstPlateId,
  plateFixed = false,
  orderId,
  notice,
  onClose,
}: PrinterChooserProps) {
  const { t } = useLingui();
  const api = useApi();
  const views = useQuery(printersQuery(api)).data ?? [];
  const [plateId, setPlateId] = useState<string | null>(firstPlateId ?? null);
  const chosen = plates.find((entry) => entry.plateId === plateId) ?? plates[0];
  const printers = useQuery({
    ...platePrintersQuery(api, chosen?.plateId ?? ''),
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
        {...(orderId === undefined ? {} : { orderId })}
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
    <Modal title={title} isOpen wide onOpenChange={(open) => !open && onClose()}>
      <div className="flex flex-col gap-4">
        {notice}
        {chosen !== undefined && (
          <div className="flex flex-wrap-reverse gap-6">
            <div className="flex min-w-0 flex-[2_1_20rem] flex-col gap-3">
              {!plateFixed && (
                <Select
                  label={t`Plate`}
                  layout="stacked"
                  labelSize="small"
                  value={chosen.plateId}
                  onChange={(id) => {
                    setPlateId(id);
                    setPrinterId(null);
                  }}
                  options={plates.map((entry) => ({ id: entry.plateId, label: entry.label }))}
                />
              )}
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
              )}
            </div>
            {pickedView !== undefined && (
              <div className="flex min-w-0 flex-[1_1_15rem] flex-col gap-3">
                <Cameras printer={pickedView} compact />
                <p className="m-0 text-meta text-muted">
                  {orderId === undefined ? (
                    <Trans>The next step is the start dialog.</Trans>
                  ) : (
                    <Trans>The next step is the start dialog, with this order first.</Trans>
                  )}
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
