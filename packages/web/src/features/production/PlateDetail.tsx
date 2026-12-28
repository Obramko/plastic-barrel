import { Add, Close, Edit, Grid, OverflowMenuVertical, Play } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Input, Menu, MenuItem, MenuTrigger, Popover, TextField } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { profilesQuery } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Select } from '../../ui/Select.tsx';
import { printersWithFilesQuery } from '../files/distribution.ts';
import { PlateOnPrinters } from '../files/PrintersWithFiles.tsx';
import { SlicerLinks } from '../files/SlicerLinksLazy.tsx';
import { VersionFilesCell } from '../files/VersionFiles.tsx';
import { VersionProjectCell } from '../files/VersionProjectLazy.tsx';
import { FillRefusal } from '../fill/FillRefusal.tsx';
import { fillRefusal } from '../fill/plan.ts';
import { PrinterChooser, versionToPrint } from '../printing/PrinterChooser.tsx';
import { PrintTimeSource } from '../printing/PrintTimeSource.tsx';
import { PlateRuns } from '../printing/RunHistory.tsx';
import { ArchivePlateDialog } from './ArchivePlateDialog.tsx';
import { BackLink, Chip, LoadState, ROW, ServiceMark, TH } from './bits.tsx';
import { ChangePrinterProfileDialog } from './ChangePrinterProfileDialog.tsx';
import { ClearsItselfTick } from './ClearsItselfTick.tsx';
import { shownVersion } from './currentVersion.ts';
import { ArchiveButton } from './PartDetail.tsx';
import { yieldChips } from './PlatesView.tsx';
import {
  filamentProfilesQuery,
  type Part,
  PLATES_KEY,
  type Plate,
  partsQuery,
  platesQuery,
  UNLINKED_PROFILES_KEY,
} from './queries.ts';
import { RenamePlateDialog } from './RenamePlateDialog.tsx';
import { VersionSettingsButton } from './VersionSettings.tsx';

type Version = Plate['versions'][number];

/**
 * A plate's page (M2a spec 2.5): its printer profile, the tags a printer must have and its versions,
 * read-only. Versions come from sliced files (M2b); a person renames, retags, moves, rates and
 * archives the plate.
 */
export function PlateDetail({ plateId }: { plateId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'catalog.manage');
  const starter = me != null && can(me, 'prints.start');
  const [printing, setPrinting] = useState(false);
  const plates = useQuery(platesQuery(api));
  const parts = useQuery(partsQuery(api));
  const printerProfiles = useQuery(profilesQuery(api));
  const [target, setTarget] = useState<{ id: string; name: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const plate = plates.data?.find((candidate) => candidate.id === plateId);
  const confirmer = me != null && can(me, 'files.confirm');

  // Someone who confirms files has now seen the plate's versions, so the notices of versions made
  // by themselves close. Best effort: a failure leaves them open and changes nothing here.
  useEffect(() => {
    if (!confirmer) return;
    void api
      .POST('/api/plates/{id}/versions-seen', { params: { path: { id: plateId } } })
      .catch(() => undefined);
  }, [api, confirmer, plateId]);

  function replace(next: Plate) {
    queryClient.setQueryData<Plate[]>(PLATES_KEY, (list) =>
      list?.map((candidate) => (candidate.id === next.id ? next : candidate)),
    );
    // An archived plate no longer waits for its filament profile's links.
    void queryClient.invalidateQueries({ queryKey: UNLINKED_PROFILES_KEY });
  }

  async function patch(body: {
    name?: string;
    requiredTags?: string[];
    clearsItself?: boolean;
  }): Promise<string | null> {
    const { data, error } = await api.PATCH('/api/plates/{id}', {
      params: { path: { id: plateId } },
      body,
    });
    if (data === undefined) return errorMessage(error) ?? t`The plate was not saved.`;
    replace(data);
    return null;
  }

  /** Archives or restores the plate; one that queue rows print asks first what they do. */
  async function setArchived(archived: boolean): Promise<string | null> {
    const { data, error } = await api.PATCH('/api/plates/{id}', {
      params: { path: { id: plateId } },
      body: { archived },
    });
    if (data !== undefined) {
      replace(data);
      return null;
    }
    if (error?.code === 'plate_in_rows') {
      setArchiving(true);
      return null;
    }
    return errorMessage(error) ?? t`The plate was not saved.`;
  }

  if (plate === undefined) {
    return (
      <>
        <BackLink to="/plates">
          <Trans>Plates</Trans>
        </BackLink>
        {plates.data === undefined ? (
          <LoadState failed={plates.isError}>
            <Trans>Loading the plate…</Trans>
          </LoadState>
        ) : (
          <p className="m-0 text-muted">
            <Trans>That plate no longer exists.</Trans>
          </p>
        )}
      </>
    );
  }

  const profileName = (id: string) =>
    printerProfiles.data?.find((entry) => entry.id === id)?.name ?? '…';

  const shown = shownVersion(plate);
  return (
    <>
      <BackLink to="/plates">
        <Trans>Plates</Trans>
      </BackLink>
      <PageHeader
        title={plate.name}
        summary={
          <>
            {plate.service && <ServiceMark />}
            {plate.archived && <Chip>{t`Archived`}</Chip>}
            <SlicerLinks plateId={plate.id} canRemove={confirmer} />
          </>
        }
        actions={
          (starter || manage || (shown !== undefined && !plate.service)) && (
            <div className="flex flex-wrap items-start gap-2">
              {starter && <PrintPlate plate={plate} onPress={() => setPrinting(true)} />}
              {shown !== undefined && !plate.service && <FillFrom plate={plate} />}
              {manage && (
                <>
                  <Button variant="quiet" onPress={() => setRenaming(true)}>
                    <Edit size={16} aria-hidden="true" />
                    <Trans>Rename</Trans>
                  </Button>
                  <ArchiveButton archived={plate.archived} onPress={setArchived} />
                </>
              )}
            </div>
          )
        }
      />
      <div className="flex max-w-[80rem] flex-col gap-6">
        <div className="flex flex-col gap-6 desk:flex-row desk:items-start">
          {manage ? (
            <Select
              layout="stacked"
              className="desk:w-96"
              label={t`Printer profile`}
              description={t`A plate fits only printers of this profile.`}
              options={(printerProfiles.data ?? []).map((entry) => ({
                id: entry.id,
                label: entry.name,
              }))}
              value={plate.printerProfileId}
              onChange={(id) => {
                if (id !== plate.printerProfileId) setTarget({ id, name: profileName(id) });
              }}
            />
          ) : (
            <div className="flex flex-col gap-1.5">
              <span className="font-medium">
                <Trans>Printer profile</Trans>
              </span>
              <span>{profileName(plate.printerProfileId)}</span>
              <span className="text-meta text-muted">
                <Trans>A plate fits only printers of this profile.</Trans>
              </span>
            </div>
          )}
          <PlateTags tags={plate.requiredTags} manage={manage} onChange={patch} />
        </div>
        <ClearsItself plate={plate} manage={manage} onChange={patch} />
        <UnmappedWarning plate={plate} parts={parts.data} />
        {shown !== undefined && (
          <PlateOnPrinters
            plate={plate}
            version={shown}
            isCurrent={shown.id === plate.currentVersionId}
          />
        )}
        <VersionTable plate={plate} parts={parts.data} />
        <PlateRuns plateId={plate.id} />
      </div>
      <ChangePrinterProfileDialog
        plate={plate}
        target={target}
        currentName={profileName(plate.printerProfileId)}
        onClose={() => setTarget(null)}
        onChanged={replace}
      />
      {archiving && (
        <ArchivePlateDialog
          plate={plate}
          onClose={() => setArchiving(false)}
          onArchived={replace}
        />
      )}
      {printing && <PrintThisPlate plate={plate} onClose={() => setPrinting(false)} />}
      {renaming && (
        <RenamePlateDialog
          plate={plate}
          onClose={() => setRenaming(false)}
          onSubmit={(name) => patch({ name })}
        />
      )}
    </>
  );
}

/**
 * "Print" on a plate's page, off with the reason when the plate cannot print. Plain, since
 * "Distribute to printers" is the page's brass button.
 */
function PrintPlate({ plate, onPress }: { plate: Plate; onPress: () => void }) {
  const reasonId = useId();
  const reason = plate.archived ? (
    <Trans>An archived plate does not print.</Trans>
  ) : plate.waitsForFile ? (
    <Trans>Waiting for its file from OrcaSlicer.</Trans>
  ) : versionToPrint(plate) !== null ? null : plate.versions.some((version) => version.hasFile) ? (
    <Trans>No version file gives the print time and bed temperature.</Trans>
  ) : (
    <Trans>No version has a file to print.</Trans>
  );
  return (
    <div className="flex flex-col items-start gap-1.5 desk:items-end">
      <Button
        isDisabled={reason !== null}
        {...(reason === null ? {} : { 'aria-describedby': reasonId })}
        onPress={onPress}
      >
        <Play size={16} aria-hidden="true" />
        <Trans>Print</Trans>
      </Button>
      {reason !== null && (
        <span id={reasonId} className="max-w-60 text-meta text-muted desk:text-right">
          {reason}
        </span>
      )}
    </div>
  );
}

/** "Fill the bed", off with the reason when the shown version has no project to take parts from. */
function FillFrom({ plate }: { plate: Plate }) {
  const reasonId = useId();
  const navigate = useNavigate();
  const reason = fillRefusal(shownVersion(plate));
  return (
    <div className="flex flex-col items-start gap-1.5 desk:items-end">
      <Button
        isDisabled={reason !== null}
        {...(reason === null ? {} : { 'aria-describedby': reasonId })}
        onPress={() =>
          void navigate({ to: '/plates/$plateId/fill', params: { plateId: plate.id } })
        }
      >
        <Grid size={16} aria-hidden="true" />
        <Trans>Fill the bed</Trans>
      </Button>
      {reason !== null && (
        <span id={reasonId} className="max-w-60 text-meta text-muted desk:text-right">
          <FillRefusal reason={reason} />
        </span>
      )}
    </div>
  );
}

/** Only the printer to choose: the plate is this one, at its current version. */
function PrintThisPlate({ plate, onClose }: { plate: Plate; onClose: () => void }) {
  const { t } = useLingui();
  const version = versionToPrint(plate);
  const name = plate.name;
  return (
    <PrinterChooser
      title={t`Print ${name}`}
      plates={
        version === null
          ? []
          : [
              {
                plateId: plate.id,
                versionId: version.id,
                profileId: plate.printerProfileId,
                label: name,
              },
            ]
      }
      plateFixed
      onClose={onClose}
    />
  );
}

/** Whether the code of a plate whose file repeats it takes the parts off (repeated G-code design 5.7). */
function ClearsItself({
  plate,
  manage,
  onChange,
}: {
  plate: Plate;
  manage: boolean;
  onChange: (body: { clearsItself: boolean }) => Promise<string | null>;
}) {
  const { t } = useLingui();
  const [error, setError] = useState<string | null>(null);
  if (shownVersion(plate)?.repeats == null) return null;

  async function save(clearsItself: boolean) {
    setError(null);
    setError(
      await onChange({ clearsItself }).catch(
        () => t`Could not reach the server. Try again in a moment.`,
      ),
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <ClearsItselfTick isSelected={plate.clearsItself} isDisabled={!manage} onChange={save} />
      {error !== null && <Alert tone="error">{error}</Alert>}
    </div>
  );
}

function PlateTags({
  tags,
  manage,
  onChange,
}: {
  tags: readonly string[];
  manage: boolean;
  onChange: (body: { requiredTags: string[] }) => Promise<string | null>;
}) {
  const { t } = useLingui();
  const labelId = useId();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function save(next: string[]) {
    setError(null);
    const problem = await onChange({ requiredTags: next }).catch(
      () => t`Could not reach the server. Try again in a moment.`,
    );
    setError(problem);
    return problem === null;
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const tag = draft.trim();
    if (tag === '' || tags.includes(tag)) {
      setDraft('');
      return;
    }
    if (await save([...tags, tag])) {
      setDraft('');
      setAdding(false);
    }
  }

  return (
    <fieldset aria-labelledby={labelId} className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <span id={labelId} className="font-medium">
        <Trans>Tags a printer must have</Trans>
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {tags.length === 0 && !manage && (
          <span className="text-muted">
            <Trans>None: any printer of the profile fits.</Trans>
          </span>
        )}
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex min-h-11 items-center gap-1 rounded-full border border-control-edge pr-1 pl-3"
          >
            {tag}
            {manage && (
              <Button
                variant="quiet"
                size="icon"
                aria-label={t`Remove the tag ${tag}`}
                onPress={() => void save(tags.filter((entry) => entry !== tag))}
              >
                <Close size={16} aria-hidden="true" />
              </Button>
            )}
          </span>
        ))}
        {manage &&
          (adding ? (
            <form onSubmit={(event) => void add(event)} className="flex items-center gap-2">
              <TextField aria-label={t`New tag`} value={draft} onChange={setDraft} autoFocus>
                <Input className="field min-h-11 w-40 px-3 text-text outline-brass-hi data-[focus-visible]:outline-2" />
              </TextField>
              <Button type="submit">
                <Trans>Add</Trans>
              </Button>
            </form>
          ) : (
            <Button variant="quiet" onPress={() => setAdding(true)}>
              <Add size={16} aria-hidden="true" />
              <Trans>Add a tag</Trans>
            </Button>
          ))}
      </div>
      {error !== null && <Alert tone="error">{error}</Alert>}
    </fieldset>
  );
}

/**
 * Names the colours of parts that some versions leave without a slot, such as "ears" added to the
 * laser mouse after version 1: the scheduler ignores those versions (plan R19).
 */
function UnmappedWarning({ plate, parts }: { plate: Plate; parts: readonly Part[] | undefined }) {
  const { t, i18n } = useLingui();
  const list = new Intl.ListFormat(i18n.locale, { type: 'conjunction' });
  const gaps = new Map<string, { partId: string; roleId: string }>();
  for (const version of plate.versions) {
    for (const gap of version.unmapped) gaps.set(`${gap.partId}/${gap.roleId}`, gap);
  }
  if (gaps.size === 0) return null;
  return (
    <Alert tone="warning">
      {[...gaps.values()].map(({ partId, roleId }) => {
        const part = parts?.find((entry) => entry.id === partId);
        const partName = part?.name ?? '…';
        const colour = part?.roles.find((role) => role.id === roleId)?.name ?? '…';
        const ignored = plate.versions.filter((version) =>
          version.unmapped.some((gap) => gap.partId === partId && gap.roleId === roleId),
        );
        const mapping = plate.versions.filter((version) =>
          version.roles.some((role) => role.partId === partId && role.roleId === roleId),
        );
        const last = ignored.at(-1)?.number ?? 0;
        const ignoredList = list.format(ignored.map((version) => String(version.number)));
        const mappingList = list.format(mapping.map((version) => String(version.number)));
        const sentences = [
          t`The part ${partName} got a new colour, “${colour}”, after version ${last}.`,
          t({
            message: plural(ignored.length, {
              one: `Version ${ignoredList} does not say which slot prints it, so the scheduler ignores it.`,
              other: `Versions ${ignoredList} do not say which slot prints it, so the scheduler ignores them.`,
            }),
          }),
          ...(mapping.length === 0
            ? []
            : [
                t({
                  message: plural(mapping.length, {
                    one: `Version ${mappingList} says it.`,
                    other: `Versions ${mappingList} say it.`,
                  }),
                }),
              ]),
        ];
        return (
          <p key={`${partId}/${roleId}`} className="m-0">
            {sentences.join(' ')}
          </p>
        );
      })}
    </Alert>
  );
}

function VersionTable({ plate, parts }: { plate: Plate; parts: readonly Part[] | undefined }) {
  const { t } = useLingui();
  const api = useApi();
  const filamentProfiles = useQuery(filamentProfilesQuery(api));
  const captionId = useId();
  const newestFirst = [...plate.versions].reverse();
  const printers = useQuery(printersWithFilesQuery(api, plate.id)).data?.printers ?? [];
  const onPrinters = (versionId: string) =>
    printers.filter((printer) => printer.holds.some((held) => held.versionId === versionId)).length;
  const profileName = (id: string) =>
    filamentProfiles.data?.find((entry) => entry.id === id)?.name ?? '…';
  // On a phone each row stacks into a card, and each cell names itself.
  const CELL = 'flex flex-wrap items-center gap-2 px-3 py-1 desk:table-cell desk:py-3';
  const INLINE = 'text-meta text-muted desk:hidden';

  return (
    <section aria-labelledby={captionId} className="flex flex-col gap-3">
      <h2 id={captionId} className="m-0 font-semibold text-heading">
        <Trans>Versions</Trans>
      </h2>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          A new version comes from a new file linked to this plate. A version never changes: new
          work uses the current one, queued and running work keeps its own.
        </Trans>
      </p>
      {newestFirst.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          {plate.waitsForFile ? (
            <Trans>
              Waiting for its file from OrcaSlicer. Open the project that was filled for it, slice
              the bed and send it with the farm’s plugin: that makes the first version.
            </Trans>
          ) : (
            <Trans>No versions yet.</Trans>
          )}
        </p>
      ) : (
        <table aria-labelledby={captionId} className="block w-full border-collapse desk:table">
          <thead className="hidden desk:table-header-group">
            <tr>
              <th className={TH}>
                <Trans>Version</Trans>
              </th>
              <th className={TH}>
                <Trans>Yields</Trans>
              </th>
              <th className={TH}>
                <Trans>Filament slots</Trans>
              </th>
              <th className={`${TH} text-right`}>
                <Trans>Time</Trans>
              </th>
              <th className={`${TH} text-right`}>
                <Trans>On printers</Trans>
              </th>
              <th className={TH}>
                <Trans>Sent by</Trans>
              </th>
              <th className={TH}>
                <Trans>File</Trans>
              </th>
            </tr>
          </thead>
          <tbody className="block border-rule border-t desk:table-row-group desk:border-t-0">
            {newestFirst.map((version, index) => (
              <tr
                key={version.id}
                className={`block border-rule border-b py-2 desk:table-row desk:border-b-0 desk:py-0 ${ROW}`}
              >
                <td className={`${CELL} font-medium`}>
                  <span className="inline-flex flex-wrap items-center gap-2">
                    {t`Version ${version.number}`}
                    {version.id === plate.currentVersionId && (
                      <Chip tone="brass">{t`current`}</Chip>
                    )}
                    {index === 0 && version.id !== plate.currentVersionId && (
                      <Chip>{t`newest`}</Chip>
                    )}
                  </span>
                </td>
                <td className={CELL}>
                  <span className={INLINE}>
                    <Trans>Yields:</Trans>
                  </span>
                  <span className="flex flex-wrap gap-1">{yieldChips(version.yields, parts)}</span>
                </td>
                <td className={CELL}>
                  <span className={INLINE}>
                    <Trans>Slots:</Trans>
                  </span>
                  <span className="flex flex-col gap-1">
                    {version.slots.map((slot) => (
                      <span key={slot.slot} className="flex flex-wrap items-center gap-2">
                        <Chip>{t`Slot ${slot.slot}`}</Chip>
                        <span className="font-medium">{profileName(slot.filamentProfileId)}</span>
                        <span className="mono whitespace-nowrap text-meta text-muted">
                          {t`${Math.round(slot.grams)} g`}
                        </span>
                      </span>
                    ))}
                  </span>
                </td>
                <td className={`${CELL} desk:text-right`}>
                  <span className={INLINE}>
                    <Trans>Time:</Trans>
                  </span>
                  <VersionTime version={version} />
                </td>
                <td className={`${CELL} desk:text-right`}>
                  <span className={INLINE}>
                    <Trans>On printers:</Trans>
                  </span>
                  <span className="mono">{onPrinters(version.id)}</span>
                </td>
                <td className={CELL}>
                  <span className={INLINE}>
                    <Trans>Sent by:</Trans>
                  </span>
                  {version.sentByName ?? <span className="text-muted">—</span>}
                </td>
                <td className={CELL}>
                  <span className={INLINE}>
                    <Trans>File:</Trans>
                  </span>
                  <VersionFilesCell
                    versionId={version.id}
                    fallback={<FileState version={version} />}
                  />
                  <VersionSettingsButton version={version} versions={plate.versions} />
                  <VersionActions plate={plate} version={version} />
                  <VersionProjectCell versionId={version.id} number={version.number} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/**
 * The print time the farm counts with for a version, with the mark of where it comes from: its
 * finished prints, else the slicer.
 */
function VersionTime({ version }: { version: Version }) {
  const { t } = useLingui();
  const seconds = version.historyS ?? version.durationS;
  const { repeats } = version;
  const time = (
    <span className="inline-flex items-center gap-1">
      <span className="mono whitespace-nowrap">
        <Duration seconds={seconds} />
      </span>
      {seconds !== null && (
        <PrintTimeSource fromHistory={version.historyS !== null} slicerS={version.durationS} />
      )}
    </span>
  );
  if (repeats == null) return time;
  return (
    <span className="inline-flex flex-col desk:items-end">
      {time}
      <span className="text-meta text-muted">
        {repeats.passes === null
          ? t`one pass, the file repeats without end`
          : t({
              message: plural(repeats.passes, {
                one: 'one pass, the file repeats # time',
                other: 'one pass, the file repeats # times',
              }),
            })}
      </span>
    </span>
  );
}

/** A print time as the plate page writes it: "3 h 20", or "45 min" under an hour. */
function Duration({ seconds }: { seconds: number | null }) {
  const { t } = useLingui();
  if (seconds === null) return <>—</>;
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return <>{hours === 0 ? t`${rest} min` : t`${hours} h ${String(rest).padStart(2, '0')}`}</>;
}

const MENU_ITEM = 'popup-item desk:pointer-fine:min-h-9';

/** Whether a version can print: it has its file, a print time and a bed temperature. */
const canPrint = (version: Version) =>
  version.hasFile && version.durationS !== null && version.bedTempC !== null;

/**
 * A version's "⋯" menu on the plate page (plate current version spec 6): "Make current" for a
 * version that can print and is not current, "Delete version" while the plate has another. Each
 * asks first; a refusal shows in its dialog.
 */
function VersionActions({ plate, version }: { plate: Plate; version: Version }) {
  const { t } = useLingui();
  const api = useApi();
  const client = useQueryClient();
  const me = useMe().data;
  const [asking, setAsking] = useState<'current' | 'delete' | null>(null);
  const number = version.number;
  const isCurrent = version.id === plate.currentVersionId;
  const canChoose = canPrint(version) && !isCurrent;
  const canDelete = plate.versions.length > 1;
  if (me == null || !can(me, 'files.confirm') || (!canChoose && !canDelete)) return null;
  // Once the current version is gone, the newest other one that can print takes its place.
  const next = isCurrent
    ? (plate.versions.findLast((other) => other.id !== version.id && canPrint(other)) ?? null)
    : null;
  const nextNumber = next?.number ?? 0;

  async function settle(response: Response, error: unknown, fallback: string) {
    if (!response.ok) return errorMessage(error) ?? fallback;
    // The version new work prints may name another filament profile.
    void client.invalidateQueries({ queryKey: UNLINKED_PROFILES_KEY });
    await client.invalidateQueries({ queryKey: PLATES_KEY });
    return null;
  }

  async function choose(): Promise<string | null> {
    const { response, error } = await api.PUT('/api/plates/{id}/current-version', {
      params: { path: { id: plate.id } },
      body: { versionId: version.id },
    });
    return settle(response, error, t`The version was not made current.`);
  }

  async function remove(): Promise<string | null> {
    const { response, error } = await api.DELETE('/api/plate-versions/{id}', {
      params: { path: { id: version.id } },
    });
    return settle(response, error, t`The version was not deleted.`);
  }

  return (
    <>
      <MenuTrigger>
        <Button variant="quiet" size="icon" aria-label={t`Actions for version ${number}`}>
          <OverflowMenuVertical size={16} aria-hidden="true" />
        </Button>
        <Popover placement="bottom end" className="popup min-w-48 p-1">
          <Menu
            className="outline-none"
            onAction={(key) => setAsking(key === 'current' ? 'current' : 'delete')}
          >
            {canChoose && (
              <MenuItem id="current" className={MENU_ITEM}>
                <Trans>Make current</Trans>
              </MenuItem>
            )}
            {canDelete && (
              <MenuItem id="delete" className={`${MENU_ITEM} text-err`}>
                <Trans>Delete version</Trans>
              </MenuItem>
            )}
          </Menu>
        </Popover>
      </MenuTrigger>
      <ConfirmDialog
        title={t`Make version ${number} current?`}
        isOpen={asking === 'current'}
        onClose={() => setAsking(null)}
        tone="brass"
        confirmLabel={t`Make current`}
        onConfirm={choose}
      >
        <Trans>
          New prints of this plate, sends to printers and re-slices use version {number}. Queued and
          running work keeps its own version.
        </Trans>
      </ConfirmDialog>
      <ConfirmDialog
        title={t`Delete version ${number}?`}
        isOpen={asking === 'delete'}
        onClose={() => setAsking(null)}
        confirmLabel={t`Delete version`}
        onConfirm={remove}
      >
        <Trans>
          It leaves the list, its files go and it cannot print again. Print history keeps it. Copies
          on printers stay. This cannot be undone.
        </Trans>{' '}
        {isCurrent &&
          (next === null ? (
            <Trans>The plate will have no version to print.</Trans>
          ) : (
            <Trans>Version {nextNumber} becomes current.</Trans>
          ))}
      </ConfirmDialog>
    </>
  );
}

function FileState({ version }: { version: Version }) {
  const dates = useDates();
  if (version.filesDeletedAt !== null) {
    const day = dates.format(new Date(version.filesDeletedAt), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
    return (
      <span className="flex flex-col items-start gap-1 pb-1.5">
        <span className="inline-flex min-h-6 items-center rounded-full border border-rule px-2.5 text-meta text-muted">
          <Trans>File deleted on {day}</Trans>
        </span>
        <span className="text-meta text-muted">
          <Trans>It cannot print. Its counts and prints stay.</Trans>
        </span>
      </span>
    );
  }
  return version.hasFile ? (
    <span className="inline-flex min-h-6 items-center rounded-full border border-done/40 px-2.5 text-done text-meta">
      <Trans>File attached</Trans>
    </span>
  ) : (
    <span className="inline-flex min-h-6 items-center rounded-full border border-check/40 px-2.5 text-check text-meta">
      <Trans>No file: cannot print yet</Trans>
    </span>
  );
}
