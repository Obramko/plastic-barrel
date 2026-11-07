import { CheckmarkFilled, Document, Folder, Search } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Input, Label, SearchField } from 'react-aria-components';
import { type PrinterView, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { useDuration } from '../files/describe.tsx';
import { PrinterFileBrowser } from '../files/PrinterFileBrowser.tsx';
import { PrinterSays } from '../printer/PrinterSays.tsx';
import { type PlateChoice, printerPlatesQuery } from './queries.ts';
import { useRefusalText } from './refusals.ts';
import { useHeatingText } from './StrayHeat.tsx';
import { useStrayHeat } from './useOpenRuns.ts';

export interface PlatePickerProps {
  printer: PrinterView;
  onPick: (choice: PlateChoice) => void;
  onPickPlate: (plateId: string) => void;
  onPrintOnce: (file: { path: string; sizeBytes: number; modifiedAt: string }) => void;
  onLinked: (versionId: string) => void;
  onClose: () => void;
}

/** A version's thumbnail, or an empty frame for a file without one. */
export function PlatePicture({ url }: { url: string | null }) {
  const frame = 'size-11 shrink-0 rounded-control border border-rule bg-surface';
  return url === null ? (
    <span aria-hidden="true" className={`${frame} flex items-center justify-center text-faint`}>
      <Document size={20} />
    </span>
  ) : (
    <img src={url} alt="" className={`${frame} object-contain`} />
  );
}

function PlateRow({
  choice,
  printerName,
  onPick,
}: {
  choice: PlateChoice;
  printerName: string;
  onPick: () => void;
}) {
  const { t } = useLingui();
  const duration = useDuration();
  const { versionNumber } = choice;
  const grams = Math.round(choice.grams);
  const time = choice.durationS === null ? null : duration(choice.durationS);
  return (
    <li>
      <Button
        variant="plain"
        onPress={onPick}
        className="flex min-h-16 w-full items-center gap-4 text-left"
      >
        <PlatePicture url={choice.thumbnailUrl} />
        <span className="flex min-w-0 grow flex-col">
          <span className="truncate font-medium text-text">{choice.plateName}</span>
          <span className="text-muted text-sm">
            {time === null
              ? t`version ${versionNumber}, ${grams} g`
              : t`version ${versionNumber}, ${time}, ${grams} g`}
          </span>
        </span>
        {choice.onPrinter && (
          <span className="flex shrink-0 items-center gap-1.5 text-sm">
            <CheckmarkFilled size={16} aria-hidden="true" className="text-done" />
            <Trans>on {printerName} already</Trans>
          </span>
        )}
      </Button>
    </li>
  );
}

/** "Print" on a printer's page: the plates it can print, and its files behind a button (D1). */
export function PlatePicker({
  printer,
  onPick,
  onPickPlate,
  onPrintOnce,
  onLinked,
  onClose,
}: PlatePickerProps) {
  const { t } = useLingui();
  const api = useApi();
  const printerName = printer.name;
  const refusalText = useRefusalText(printerName);
  const heatingText = useHeatingText(printer);
  const stray = useStrayHeat()(printer);
  const plates = useQuery(printerPlatesQuery(api, printer.id));
  const [search, setSearch] = useState('');
  const [filesOpen, setFilesOpen] = useState(false);
  const needle = search.trim().toLocaleLowerCase();
  const listed = (plates.data?.printable ?? []).filter((choice) =>
    choice.plateName.toLocaleLowerCase().includes(needle),
  );
  const refusals = plates.data?.refusals ?? [];
  const writesOff = refusals.includes('print_writes_off');
  const count = listed.length;
  return (
    <Modal
      title={t`Print on ${printerName}`}
      isOpen
      onOpenChange={(open) => !open && onClose()}
      wide
    >
      <div className="flex min-w-0 flex-col gap-4">
        <PrinterSays printer={printer} />
        {refusals.map((refusal) => (
          <Alert key={refusal} tone="warning">
            {refusal === 'heating' ? heatingText(stray) : refusalText(refusal)}
            {refusal === 'print_writes_off' && (
              <>
                {' '}
                <Trans>
                  The server’s PB_PRINT_WRITE_HOSTS does not list it. Uploads, heating and starts
                  are refused; everything else works.
                </Trans>
              </>
            )}
          </Alert>
        ))}
        <SearchField
          aria-label={t`Search plates and files`}
          value={search}
          onChange={setSearch}
          className="relative"
        >
          <Label className="sr-only">
            <Trans>Search plates and files</Trans>
          </Label>
          <Input
            placeholder={t`Search plates and files`}
            className="min-h-11 w-full rounded-control border border-rule bg-surface px-3 pr-9 text-text"
          />
          <Search
            size={16}
            aria-hidden="true"
            className="-translate-y-1/2 absolute top-1/2 right-3 text-muted"
          />
        </SearchField>
        {plates.isError && (
          <Alert tone="error">
            <Trans>Could not read the plates.</Trans>
          </Alert>
        )}
        <h3 className="m-0 text-base">
          <Trans>Plates</Trans> <span className="text-muted">{count}</span>
        </h3>
        {plates.data !== undefined && count === 0 && (
          <p className="m-0 text-muted">
            <Trans>No plate can print on {printerName} now.</Trans>
          </p>
        )}
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {listed.map((choice) => (
            <PlateRow
              key={choice.plateId}
              choice={choice}
              printerName={printerName}
              onPick={() => onPick(choice)}
            />
          ))}
        </ul>
        <div>
          <Button
            variant="plain"
            aria-expanded={filesOpen}
            onPress={() => setFilesOpen((was) => !was)}
          >
            <Folder size={16} aria-hidden="true" />
            <Trans>Files on {printerName}</Trans>
          </Button>
        </div>
        {filesOpen && (
          <PrinterFileBrowser
            printerId={printer.id}
            printerName={printerName}
            mode="pick"
            onChoosePlate={onPickPlate}
            onLinked={onLinked}
            {...(writesOff ? {} : { onPrintOnce })}
          />
        )}
        <div className="flex justify-end">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
