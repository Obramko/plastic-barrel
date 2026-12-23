import { Play, Repeat } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { useDuration } from '../files/describe.tsx';
import { Cameras } from '../printer/Cameras.tsx';
import { PrinterSays } from '../printer/PrinterSays.tsx';
import { FILAMENT_PROFILES_KEY, linkSuggestionsQuery } from '../production/queries.ts';
import { RowCreditTick, useRowCandidate } from '../queues/RowCredit.tsx';
import { SpoolLabel } from '../spools/SpoolLabel.tsx';
import { SpoolPicker } from '../spools/SpoolPicker.tsx';
import { usePlateTime } from './PlatePicker.tsx';
import { PlatePicture } from './PlatePicture.tsx';
import {
  type PlateChoice,
  PRINT_RUNS_KEY,
  PRINT_START_KEY,
  type StartPreview,
  startPreviewQuery,
  startPrint,
} from './queries.ts';
import { RepairRefusal } from './RepairWayOut.tsx';
import { useRefusalText } from './refusals.ts';
import { SpoolWarnings } from './SpoolWarnings.tsx';
import { StartOverrides } from './StartOverrides.tsx';
import { HeatingRefusal } from './StrayHeat.tsx';
import { ToolSpools } from './ToolSpools.tsx';
import { UntrackedLine } from './UntrackedLine.tsx';

/** A file on the printer, as the person saw it when they chose it. */
export interface OnceFile {
  path: string;
  sizeBytes: number;
  modifiedAt: string;
}

/**
 * The plate version a start is for. A plate from the picker has all of `PlateChoice`; one named by a
 * repeat knows only its version, and the dialog leaves out what it does not know.
 */
export type PlateTarget = Pick<
  PlateChoice,
  'plateId' | 'plateName' | 'versionId' | 'versionNumber'
> &
  Partial<Pick<PlateChoice, 'thumbnailUrl' | 'durationS' | 'historyS' | 'grams'>>;

/** A one-off file the farm keeps (plain printing 4.2): printed with no plate and no parts. */
export interface OneOffTarget {
  id: string;
  /** The file's name, such as "Keychain cat.gcode". */
  name: string;
  thumbnailUrl: string | null;
}

export type StartChoice =
  | {
      kind: 'plate';
      choice: PlateTarget;
      /** The queue row the start is for, as "Next from the queues" chose it. */
      rowId?: string;
    }
  | { kind: 'file'; file: OnceFile }
  | { kind: 'upload'; upload: OneOffTarget };

export interface StartDialogProps {
  printer: PrinterView;
  target: StartChoice;
  /** Why the dialog opens, shown at the top, such as the reasons a repeat did not start. */
  notice?: string;
  onClose: () => void;
}

/** The one screen of a start by hand (D1): camera, plate, spool, power. */
export function StartDialog({ printer, target, notice, onClose }: StartDialogProps) {
  const credit = useRowCandidate(
    printer.id,
    target.kind === 'plate' ? target.choice.plateId : null,
    target.kind === 'plate' ? target.rowId : undefined,
  );
  const [counted, setCounted] = useState(true);
  const { t } = useLingui();
  const api = useApi();
  const client = useQueryClient();
  const me = useMe().data;
  const printerName = printer.name;
  const refusalText = useRefusalText(printerName);
  const canOverride = me != null && can(me, 'prints.override');
  const canMap = me != null && can(me, 'filaments.map');
  const canOperate = me != null && can(me, 'printers.operate');
  /** The spools a person picked for tools, by tool. */
  const [picked, setPicked] = useState<Record<number, string>>({});
  const spoolsPicked = Object.entries(picked)
    .map(([slot, spoolId]) => `${slot}:${spoolId}`)
    .join(',');
  const preview = useQuery({
    ...startPreviewQuery(
      api,
      printer.id,
      target.kind === 'plate'
        ? {
            versionId: target.choice.versionId,
            ...(spoolsPicked === '' ? {} : { spools: spoolsPicked }),
          }
        : target.kind === 'upload'
          ? { uploadId: target.upload.id, ...(spoolsPicked === '' ? {} : { spools: spoolsPicked }) }
          : { path: target.file.path },
    ),
    placeholderData: keepPreviousData,
  });
  const [saved, setSaved] = useState<number[]>([]);
  const [throughBlock, setThroughBlock] = useState(false);
  const [ignoringHeat, setIgnoringHeat] = useState(false);
  const [printingInRepair, setPrintingInRepair] = useState(false);
  const [power, setPower] = useState<'wait' | 'over_budget'>('wait');
  const [choosingSpool, setChoosingSpool] = useState(false);
  const [choosingFor, setChoosingFor] = useState<StartPreview['tools'][number] | null>(null);
  const [askingUnknown, setAskingUnknown] = useState(false);
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);

  const data = preview.data;
  const stray = data?.strayHeat === true;

  // A word given about heat that went away says nothing about the next.
  useEffect(() => {
    if (stray) return;
    setIgnoringHeat(false);
    setAnswer((was) => (was === 'heating' ? null : was));
  }, [stray]);

  const blocked = data?.block != null && !throughBlock;
  const refusals = data?.refusals ?? [];
  const overHeat = ignoringHeat && stray && refusals.includes('heating');
  const inRepair = refusals.includes('out_of_service');
  // A word to print in repair counts only while the printer is in repair.
  const overRepair = printingInRepair && inRepair;
  const refused = refusals.filter(
    (refusal) =>
      !(refusal === 'heating' && overHeat) && !(refusal === 'out_of_service' && overRepair),
  );
  const isOnce = target.kind !== 'plate';
  const name =
    target.kind === 'file'
      ? target.file.path.slice(target.file.path.lastIndexOf('/') + 1)
      : target.kind === 'upload'
        ? target.upload.name
        : '';
  const plateName = target.kind === 'plate' ? target.choice.plateName : '';
  const title = isOnce
    ? t`Print ${name} once on ${printerName}`
    : t`Print ${plateName} on ${printerName}`;
  const spool = data?.spool ?? null;
  const tools = data?.tools ?? [];
  // A list says what may be on a tool, and an empty one stops the start with words of its own.
  const unknownTools = tools.filter(
    (tool) => tool.spool === null && tool.untracked == null && !tool.empty,
  );
  const unknownNames = unknownTools.map((tool) => `T${tool.slot}`).join(', ');
  const unknownColours = unknownTools.flatMap((tool) => tool.roles).join(', ');

  // Only a new profile has a proposal, and only a spool that is not linked asks for one.
  const unlinked = (data?.warnings ?? []).filter((warning) => warning.kind === 'not_linked');
  const suggested = useQuery({ ...linkSuggestionsQuery(api), enabled: unlinked.length > 0 });
  const proposals = suggested.isPending
    ? null
    : new Map(
        unlinked.flatMap(({ slot, profileId }) => {
          const proposal = suggested.data?.find((one) => one.filamentProfileId === profileId);
          return proposal === undefined ? [] : [[slot, proposal] as const];
        }),
      );

  /** What the start saves: a proposal that holds the loaded filament whole, else that filament. */
  function savedLinks() {
    const links = new Map<string, string[]>();
    const slots: number[] = [];
    for (const { slot, filamentId } of unlinked) {
      if (!saved.includes(slot)) continue;
      const proposal = proposals?.get(slot);
      if (proposal?.filamentIds.includes(filamentId ?? '')) {
        links.set(proposal.filamentProfileId, proposal.filamentIds);
      } else slots.push(slot);
    }
    if (links.size === 0 && slots.length === 0) return null;
    return {
      save: slots.length > 0,
      ...(slots.length > 0 ? { slots } : {}),
      ...(links.size > 0
        ? {
            links: [...links].map(([filamentProfileId, filamentIds]) => ({
              filamentProfileId,
              filamentIds,
            })),
          }
        : {}),
    };
  }

  async function start() {
    setPending(true);
    setAnswer(null);
    const shared = {
      spool: savedLinks(),
      overrideBlock: throughBlock,
      power,
      ...(overHeat ? { overrideHeat: true } : {}),
      ...(overRepair ? { printInRepair: true } : {}),
    };
    const spools =
      tools.length === 0
        ? {}
        : {
            // A filament entered by hand has no spool to name; left out, the server keeps it.
            spools: tools.flatMap(({ slot, spool: chosen }) =>
              chosen?.source === 'manual' ? [] : [{ slot, spoolId: chosen?.id ?? null }],
            ),
          };
    try {
      const started = await startPrint(
        api,
        printer.id,
        target.kind === 'plate'
          ? {
              versionId: target.choice.versionId,
              ...(credit !== null && counted ? { rowId: credit.row.id } : {}),
              ...spools,
              ...shared,
            }
          : target.kind === 'upload'
            ? { uploadId: target.upload.id, ...spools, ...shared }
            : { ...target.file, ...shared },
      );
      if ('refused' in started) {
        setAnswer(started.refused);
        return;
      }
      void client.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
      if (shared.spool !== null) {
        void client.invalidateQueries({ queryKey: FILAMENT_PROFILES_KEY });
      }
      void client.invalidateQueries({ queryKey: PRINT_START_KEY });
      onClose();
    } catch {
      setAnswer('unknown');
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal title={title} isOpen wide onOpenChange={(open) => !open && onClose()}>
      {notice !== undefined && <Alert tone="warning">{notice}</Alert>}
      <div className="grid min-w-0 gap-6 desk:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <Cameras printer={printer} compact />
          {target.kind === 'plate' ? (
            <>
              <PlateLine choice={target.choice} />
              <RepeatsLine repeats={data?.repeats ?? null} forRow={credit !== null && counted} />
            </>
          ) : target.kind === 'upload' ? (
            <OneOffLine
              upload={target.upload}
              printerName={printerName}
              reading={data?.oneOff ?? null}
            />
          ) : (
            <p className="m-0 text-muted text-sm">
              <Trans>
                A one-off print: no plate and no parts. It shows in {printerName}’s history and
                nothing is copied into the manager.
              </Trans>
            </p>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {inRepair && (
            <RepairRefusal
              printer={printer}
              canOperate={canOperate}
              printing={overRepair}
              onPrinting={setPrintingInRepair}
            />
          )}
          {preview.isError && (
            <Alert tone="error">
              <Trans>Could not read what this start needs.</Trans>
            </Alert>
          )}
          <PrinterSays printer={printer} />
          {refusals.map((refusal) =>
            refusal === 'out_of_service' ? null : refusal === 'heating' ? (
              <HeatingRefusal
                key={refusal}
                printer={printer}
                stray={stray}
                canOverride={canOverride}
                ignoring={overHeat}
                onIgnoring={setIgnoringHeat}
              />
            ) : (
              <Alert key={refusal} tone="error">
                {refusalText(refusal, data?.bedOverrun)}
              </Alert>
            ),
          )}
          {data?.file !== undefined && <FileNote printerName={printerName} note={data.file.note} />}
          {tools.length > 0 ? (
            <ToolSpools tools={tools} printerId={printer.id} onPick={setChoosingFor} />
          ) : (
            <section className="flex min-w-0 flex-col gap-2">
              <h3 className="m-0 text-base">
                <Trans>Filament</Trans>
              </h3>
              <div className="flex flex-wrap items-center justify-between gap-3">
                {printer.untracked != null ? (
                  <UntrackedLine entries={printer.untracked.entries} />
                ) : printer.empty != null ? (
                  <p className="m-0 font-medium">
                    <Trans>Empty</Trans>
                  </p>
                ) : spool === null ? (
                  <p className="m-0 text-muted">
                    <Trans>No filament known on {printerName}.</Trans>
                  </p>
                ) : (
                  <SpoolLabel spool={spool} left={spool} printerId={printer.id} />
                )}
                {printer.capabilities.includes('spoolman') && (
                  <Button
                    variant="plain"
                    className="w-full desk:w-auto"
                    onPress={() => setChoosingSpool(true)}
                  >
                    <Trans>Other spool</Trans>
                  </Button>
                )}
              </div>
            </section>
          )}
          {credit !== null && (
            <RowCreditTick
              candidate={credit}
              locationName={printer.location.name}
              checked={counted}
              onChange={setCounted}
            />
          )}
          {data !== undefined && (
            <>
              <SpoolWarnings
                printerName={printerName}
                preview={data}
                canMap={canMap}
                proposals={proposals}
                saved={saved}
                onSaveLink={(slot, save) =>
                  setSaved((was) => [...was.filter((one) => one !== slot), ...(save ? [slot] : [])])
                }
              />
              <StartOverrides
                printerName={printerName}
                preview={data}
                canOverride={canOverride}
                throughBlock={throughBlock}
                onThroughBlock={setThroughBlock}
                power={power}
                onPower={setPower}
              />
            </>
          )}
          {answer !== null && <Alert tone="error">{refusalText(answer, data?.bedOverrun)}</Alert>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="quiet" onPress={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              variant="brass"
              isDisabled={
                data === undefined ||
                preview.isPlaceholderData ||
                refused.length > 0 ||
                blocked ||
                pending
              }
              onPress={() => {
                if (unknownTools.length > 0) setAskingUnknown(true);
                else void start();
              }}
            >
              <Play size={16} aria-hidden="true" />
              {overRepair ? (
                <Trans>Start printing in repair</Trans>
              ) : throughBlock ? (
                <Trans>Start through the block</Trans>
              ) : (
                <Trans>Start printing</Trans>
              )}
            </Button>
          </div>
        </div>
      </div>
      <ConfirmDialog
        title={t`Start without a spool for ${unknownNames}?`}
        isOpen={askingUnknown}
        onClose={() => setAskingUnknown(false)}
        confirmLabel={t`Start printing`}
        tone="brass"
        onConfirm={async () => {
          void start();
          return null;
        }}
      >
        {unknownColours === '' ? (
          <Trans>The run will not know what {unknownNames} printed with.</Trans>
        ) : (
          <Trans>
            The run will not know the filament of {unknownColours}. A colour rule of an order cannot
            check it.
          </Trans>
        )}
      </ConfirmDialog>
      {choosingFor !== null && (
        <SpoolPicker
          isOpen
          onClose={() => setChoosingFor(null)}
          printer={{ id: printer.id, name: printerName }}
          profileId={choosingFor.profileId}
          mode="change"
          onChoose={(spoolId) => setPicked((was) => ({ ...was, [choosingFor.slot]: spoolId }))}
          onDone={() => {}}
        />
      )}
      {choosingSpool && (
        <SpoolPicker
          isOpen
          onClose={() => setChoosingSpool(false)}
          printer={{ id: printer.id, name: printerName }}
          profileId={null}
          mode="change"
          onDone={() => {
            setChoosingSpool(false);
            void client.invalidateQueries({ queryKey: PRINT_START_KEY });
          }}
        />
      )}
    </Modal>
  );
}

function PlateLine({ choice }: { choice: PlateTarget }) {
  const { t } = useLingui();
  const plateTime = usePlateTime();
  const { versionNumber } = choice;
  const grams = choice.grams === undefined ? null : Math.round(choice.grams);
  const time = plateTime(choice);
  return (
    <div className="flex items-center gap-3">
      <PlatePicture url={choice.thumbnailUrl ?? null} />
      <span className="flex min-w-0 flex-col">
        <span className="font-medium">{choice.plateName}</span>
        <span className="text-muted text-sm">
          {grams === null ? (
            t`version ${versionNumber}`
          ) : time === null ? (
            t`version ${versionNumber}, ${grams} g`
          ) : (
            <Trans>
              version {versionNumber}, {time}, {grams} g
            </Trans>
          )}
        </span>
      </span>
    </div>
  );
}

/** How often the file of the version prints its plate, and when it stops (repeated G-code design 5.7). */
function RepeatsLine({
  repeats,
  forRow,
}: {
  repeats: NonNullable<StartPreview['repeats']> | null;
  forRow: boolean;
}) {
  const { t } = useLingui();
  if (repeats === null) return null;
  const { passes } = repeats;
  return (
    <p className="m-0 flex items-start gap-2 text-muted">
      <Repeat size={16} aria-hidden="true" className="mt-1 shrink-0" />
      <span>
        {forRow
          ? passes === null
            ? t`The file repeats the plate until the row has enough.`
            : t({
                message: plural(passes, {
                  one: 'The file repeats the plate until the row has enough, at most # time.',
                  other: 'The file repeats the plate until the row has enough, at most # times.',
                }),
              })
          : passes === null
            ? t`The file repeats the plate without end. Cancel the print when you have enough.`
            : t({
                message: plural(passes, {
                  one: 'The file repeats the plate # time.',
                  other: 'The file repeats the plate # times.',
                }),
              })}
      </span>
    </p>
  );
}

/** A one-off file with the farm's reading of it: its time, filament and the bed it heats to. */
function OneOffLine({
  upload,
  printerName,
  reading,
}: {
  upload: OneOffTarget;
  printerName: string;
  reading: NonNullable<StartPreview['oneOff']> | null;
}) {
  const { t } = useLingui();
  const duration = useDuration();
  const grams = reading === null ? null : Math.round(reading.grams);
  const time = reading?.durationS == null ? null : duration(reading.durationS);
  const bed = reading?.bedTempC ?? null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <PlatePicture url={upload.thumbnailUrl} />
        <span className="flex min-w-0 flex-col">
          <span className="mono wrap-anywhere">{upload.name}</span>
          {grams !== null && (
            <span className="text-meta text-muted">
              {time === null ? t`${grams} g` : t`${time}, ${grams} g`}
            </span>
          )}
        </span>
      </div>
      <p className="m-0 text-meta text-muted">
        {bed === null ? (
          <Trans>
            A one-off print: no plate and no parts. It shows in {printerName}’s history.
          </Trans>
        ) : (
          <Trans>
            A one-off print: no plate and no parts. It shows in {printerName}’s history. The bed
            heats to {bed} °C before it starts.
          </Trans>
        )}
      </p>
    </div>
  );
}

function FileNote({
  printerName,
  note,
}: {
  printerName: string;
  note: { fileNozzleMm: number | null; profileNozzleMm: number | null; matches: boolean | null };
}) {
  const nozzle = note.fileNozzleMm;
  const own = note.profileNozzleMm;
  return (
    <Alert tone={note.matches === false ? 'warning' : 'info'}>
      <Trans>The manager cannot tell which printer this file was sliced for.</Trans>{' '}
      {nozzle === null ? (
        <Trans>{printerName} does not say which nozzle it is for.</Trans>
      ) : note.matches === true ? (
        <Trans>
          {printerName} says: nozzle {nozzle} mm, as {printerName} has.
        </Trans>
      ) : own === null ? (
        <Trans>
          {printerName} says: nozzle {nozzle} mm.
        </Trans>
      ) : (
        <Trans>
          {printerName} says: nozzle {nozzle} mm; its profile has {own} mm.
        </Trans>
      )}
    </Alert>
  );
}
