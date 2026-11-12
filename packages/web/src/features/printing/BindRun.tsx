import { ChevronDown, ChevronUp, Link as LinkIcon } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Radio, RadioGroup } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { profilesQuery } from '../../app/models.ts';
import { printersQuery } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { useDuration } from '../files/describe.tsx';
import { PartThumb } from '../production/bits.tsx';
import { ORDERS_KEY, partsQuery, STOCK_KEY } from '../production/queries.ts';
import { AllocationLines } from './AllocationLines.tsx';
import { PrintTimeSource } from './PrintTimeSource.tsx';
import {
  type AllocationLine,
  type BindBody,
  type BindPlate,
  bindOptionsQuery,
  bindRun,
  PRINT_RUNS_KEY,
  type PrintRun,
  Refused,
} from './queries.ts';

/** The nearest plates shown at first; the rest of the profile's plates wait behind one button. */
const NEAREST = 4;

/**
 * Whether a run can be bound to a plate: the manager did not start it, it has no version, and it did
 * not fail or get cancelled (such a print delivered nothing). The caller checks `prints.reject`.
 */
export function canBind(run: Pick<PrintRun, 'source' | 'versionId' | 'outcome'>): boolean {
  return (
    run.source === 'external' &&
    run.versionId === null &&
    run.outcome !== 'cancelled' &&
    run.outcome !== 'error'
  );
}

/** "1 × Laser mouse, 2 × Wand handle". */
function usePartsText(): (parts: BindPlate['versions'][number]['parts']) => string {
  const { t } = useLingui();
  return (parts) => parts.map(({ count, partName }) => t`${count} × ${partName}`).join(', ');
}

/** One plate of the list: its radio, and for the chosen one the picker of its version. */
function PlateRow({
  plate,
  versionId,
  chosen,
  imageId,
  onVersion,
}: {
  plate: BindPlate;
  versionId: string;
  chosen: boolean;
  imageId: string | null;
  onVersion: (versionId: string) => void;
}) {
  const { t } = useLingui();
  const duration = useDuration();
  const partsText = usePartsText();
  const version = plate.versions.find((candidate) => candidate.id === versionId);
  const number = version?.number ?? 0;
  const parts = partsText(version?.parts ?? []);
  const name = plate.name;
  const seconds = version === undefined ? null : (version.historyS ?? version.durationS);
  // The row is a radio, so the mark of where the time comes from is no button of its own.
  const meta =
    version === undefined || seconds === null ? (
      t`version ${number}, ${parts}`
    ) : (
      <Trans>
        version {number}, {parts},{' '}
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          {duration(seconds)}
          <PrintTimeSource
            fromHistory={version.historyS !== null}
            slicerS={version.durationS}
            interactive={false}
          />
        </span>
      </Trans>
    );
  return (
    <div
      className={`flex flex-col rounded-surface border desk:flex-row desk:items-center ${chosen ? 'border-brass/70 bg-brass-tint' : 'border-rule'}`}
    >
      <Radio
        value={plate.id}
        className="group flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-surface px-3.5 py-3 outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2"
      >
        <span
          aria-hidden="true"
          className="flex size-4.5 shrink-0 items-center justify-center rounded-full border border-control-edge group-data-[selected]:border-brass"
        >
          <span className="hidden size-2.5 rounded-full bg-brass group-data-[selected]:block" />
        </span>
        <PartThumb imageId={imageId} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="[overflow-wrap:anywhere] font-medium">{plate.name}</span>
          <span className="text-meta text-muted">{meta}</span>
        </span>
      </Radio>
      {chosen && plate.versions.length > 1 && (
        <div className="px-3.5 pb-3 desk:w-48 desk:shrink-0 desk:p-3">
          <Select
            label={t`Version of ${name}`}
            labelHidden
            layout="stacked"
            value={versionId}
            options={plate.versions.map((candidate) => {
              const candidateNumber = candidate.number;
              return { id: candidate.id, label: t`version ${candidateNumber}` };
            })}
            onChange={onVersion}
          />
        </div>
      )}
    </div>
  );
}

/** A stepper of rejects for each part the chosen version makes. */
function RejectRows({
  parts,
  counts,
  onChange,
}: {
  parts: BindPlate['versions'][number]['parts'];
  counts: Record<string, number>;
  onChange: (next: Record<string, number>) => void;
}) {
  const { t } = useLingui();
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {parts.map(({ partId, partName, count }) => (
        <li
          key={partId}
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-rule border-t py-2"
        >
          <span className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere] font-medium">
            {partName}
          </span>
          <div className="flex items-center gap-2">
            <span className="text-meta text-muted">
              <Trans>Rejected</Trans>
            </span>
            <NumberField
              label={t`Rejected ${partName}`}
              labelHidden
              incrementLabel={t`One more rejected ${partName}`}
              decrementLabel={t`One fewer rejected ${partName}`}
              minValue={0}
              maxValue={count}
              value={Math.min(counts[partId] ?? 0, count)}
              onChange={(next) => onChange({ ...counts, [partId]: next })}
            />
            <span className="text-meta text-muted">{t`of ${count}`}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * "Bind to a plate" (M2c spec 9.1, screen O3): the plate an external print is, picked from the
 * plates of the printer's profile with the nearest name first, where its parts go, its rejects, and
 * the other runs of the same file in the same step. Needs `prints.reject`; the caller checks.
 */
export function BindRunDialog({ run, onClose }: { run: PrintRun; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const dates = useDates();
  const queryClient = useQueryClient();
  // What the person picked: the plate (the nearest when null) and the version of each plate.
  const [plateId, setPlateId] = useState<string | null>(null);
  const [versionOf, setVersionOf] = useState<Record<string, string>>({});
  // A version the proposal was asked for; null until the person picks another than the nearest.
  const [asked, setAsked] = useState<string | null>(null);
  const [edited, setEdited] = useState<{ versionId: string; lines: AllocationLine[] } | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [also, setAlso] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const options = useQuery({
    ...bindOptionsQuery(api, run.id, asked),
    placeholderData: keepPreviousData,
  });
  const parts = useQuery(partsQuery(api)).data ?? [];
  const printer = useQuery(printersQuery(api)).data?.find((one) => one.id === run.printerId);
  const profiles = useQuery(profilesQuery(api)).data ?? [];
  const profileName = profiles.find((profile) => profile.id === printer?.profileId)?.name;

  const data = options.data;
  const plates = data?.plates ?? [];
  const chosen = plates.find((plate) => plate.id === plateId) ?? plates[0];
  const versionId = chosen === undefined ? null : (versionOf[chosen.id] ?? chosen.latestVersionId);
  const version = chosen?.versions.find((candidate) => candidate.id === versionId);
  const proposal =
    data?.proposal != null && data.proposal.versionId === versionId ? data.proposal : null;
  const lines: AllocationLine[] | null =
    edited !== null && edited.versionId === versionId
      ? edited.lines
      : (proposal?.allocation ?? null);
  const sameFile = data?.sameFile ?? [];
  const printerName = run.printerName;
  const name = run.path?.slice(run.path.lastIndexOf('/') + 1) ?? '';
  const when = dates.format(new Date(run.createdAt), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const others = sameFile.length;
  const bound = 1 + (also ? others : 0);
  const shown = showAll ? plates : plates.slice(0, NEAREST);
  const total = plates.length;
  const imageOf = (plate: BindPlate): string | null => {
    const first = plate.versions[0]?.parts[0];
    return parts.find((part) => part.id === first?.partId)?.imageId ?? null;
  };
  const sameFileTimes = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
    sameFile.map((other) =>
      dates.format(new Date(other.createdAt), {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
    ),
  );

  function pickPlate(next: BindPlate) {
    const nextVersion = versionOf[next.id] ?? next.latestVersionId;
    setPlateId(next.id);
    setAsked(nextVersion);
  }

  function pickVersion(next: string) {
    if (chosen === undefined) return;
    setVersionOf({ ...versionOf, [chosen.id]: next });
    setAsked(next);
  }

  async function submit() {
    if (versionId === null || version === undefined) return;
    const rejects = Object.fromEntries(
      version.parts
        .map(({ partId, count }) => [partId, Math.min(counts[partId] ?? 0, count)] as const)
        .filter(([, count]) => count > 0),
    );
    const body: BindBody = {
      versionId,
      ...(lines === null
        ? {}
        : {
            allocation: lines.map(({ orderId, batchId, partId, count }) => ({
              orderId,
              batchId,
              partId,
              count,
            })),
          }),
      ...(Object.keys(rejects).length === 0 ? {} : { rejects }),
      ...(also && others > 0 ? { alsoRunIds: sameFile.map((other) => other.id) } : {}),
    };
    setPending(true);
    setProblem(null);
    try {
      await bindRun(api, run.id, body);
    } catch (error) {
      setPending(false);
      setProblem(
        error instanceof Refused
          ? (errorMessage({ code: error.code, message: error.message }) ??
              t`The server did not bind the print.`)
          : t`Could not reach the server. Try again in a moment.`,
      );
      return;
    }
    void queryClient.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
    void queryClient.invalidateQueries({ queryKey: STOCK_KEY });
    void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
    onClose();
  }

  return (
    <Modal wide title={t`Bind to a plate`} isOpen onOpenChange={(open) => !open && onClose()}>
      <p className="m-0 max-w-prose">
        <Trans>
          {printerName} printed <span className="mono">{name}</span> on {when}. Pick the plate it
          is; the next print of this file on {printerName} counts its parts by itself.
        </Trans>
      </p>
      {data === undefined ? (
        <p role={options.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {options.isError ? (
            <Trans>Could not load the plates.</Trans>
          ) : (
            <Trans>Loading the plates…</Trans>
          )}
        </p>
      ) : chosen === undefined || version === undefined ? (
        <p className="m-0 text-muted">
          <Trans>This printer’s profile has no plates to bind to.</Trans>
        </p>
      ) : (
        <>
          <section className="flex min-w-0 flex-col gap-2">
            <h3 className="m-0 font-semibold text-base">
              <Trans>Plate</Trans>
            </h3>
            <RadioGroup
              aria-label={t`Plate`}
              value={chosen.id}
              onChange={(next) => {
                const plate = plates.find((candidate) => candidate.id === next);
                if (plate !== undefined) pickPlate(plate);
              }}
              className="flex min-w-0 flex-col gap-2"
            >
              {shown.map((plate) => (
                <PlateRow
                  key={plate.id}
                  plate={plate}
                  versionId={versionOf[plate.id] ?? plate.latestVersionId}
                  chosen={plate.id === chosen.id}
                  imageId={imageOf(plate)}
                  onVersion={pickVersion}
                />
              ))}
            </RadioGroup>
            {total > NEAREST && (
              <Button
                variant="quiet"
                className="-ml-4 self-start text-brass-hi"
                onPress={() => setShowAll(!showAll)}
              >
                {showAll
                  ? t`Show the nearest plates only`
                  : profileName === undefined
                    ? t({
                        message: plural(total, { one: 'All # plate', other: 'All # plates' }),
                      })
                    : t({
                        message: plural(total, {
                          one: `All # plate of ${profileName}`,
                          other: `All # plates of ${profileName}`,
                        }),
                      })}
                {showAll ? (
                  <ChevronUp size={14} aria-hidden="true" />
                ) : (
                  <ChevronDown size={14} aria-hidden="true" />
                )}
              </Button>
            )}
          </section>
          {lines !== null && lines.length > 0 && (
            <AllocationLines
              lines={lines}
              preview={{
                batches: data.batches,
                names: {
                  parts: Object.fromEntries(
                    version.parts.map(({ partId, partName }) => [partId, partName]),
                  ),
                },
              }}
              onChange={(index, line) =>
                setEdited({
                  versionId: version.id,
                  lines: lines.map((existing, at) => (at === index ? line : existing)),
                })
              }
            />
          )}
          {run.outcome === 'complete' && (
            <section className="flex min-w-0 flex-col gap-2">
              <h3 className="m-0 font-semibold text-base">
                <Trans>Rejects</Trans>
              </h3>
              <RejectRows parts={version.parts} counts={counts} onChange={setCounts} />
            </section>
          )}
          {others > 0 && (
            <Checkbox isSelected={also} onChange={setAlso} className="items-start">
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">
                  {t({
                    message: plural(others, {
                      one: `Also bind the other run of ${name} on ${printerName}`,
                      other: `Also bind the # other runs of ${name} on ${printerName}`,
                    }),
                  })}
                </span>
                <span className="text-meta text-muted">
                  {t`${sameFileTimes}. Their parts land as good, with “check rejects”.`}
                </span>
              </span>
            </Checkbox>
          )}
        </>
      )}
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="quiet" onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={version === undefined || options.isPlaceholderData}
          onPress={() => void submit()}
        >
          {!pending && <LinkIcon size={16} aria-hidden="true" />}
          {t({
            message: plural(bound, {
              one: 'Bind # run',
              other: 'Bind # runs',
            }),
          })}
        </Button>
      </div>
    </Modal>
  );
}
