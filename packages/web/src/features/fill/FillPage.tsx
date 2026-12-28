import { Add, ArrowLeft, Download } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { fillBedName, fillFileName } from '@plastic-barrel/core';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker } from '@tanstack/react-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover, Text } from 'react-aria-components';
import { type Api, ApiError, errorMessage, type PrinterProfile, useApi } from '../../app/api.ts';
import { modelsQuery, profilesQuery } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { BackLink, LoadState } from '../production/bits.tsx';
import { shownVersion } from '../production/currentVersion.ts';
import { PLATES_KEY, type Plate, platesQuery } from '../production/queries.ts';
import { CountChoice } from './CountChoice.tsx';
import type { Written } from './engine.ts';
import { FillRefusal } from './FillRefusal.tsx';
import { PrinterRow, type SettingsState } from './PrinterRow.tsx';
import {
  baseName,
  bedsOf,
  fillRefusal,
  groupsOf,
  type How,
  MOST,
  partName,
  settingsVersions,
  type Wanted,
} from './plan.ts';
import type { ProjectProblem, ProjectRequest, SourcePart } from './projects.ts';
import type { SearchFor, SearchView } from './searches.ts';
import { type FillTools, useFillTools } from './useFillTools.ts';

const FIRST_COUNTS = [1, 5, 10, 20];
const SPACING = 2;

/** The page that fills beds with the parts of a plate and makes slicer projects of them. */
export function FillPage({ plateId }: { plateId: string }) {
  const api = useApi();
  const plates = useQuery(platesQuery(api));
  const profiles = useQuery(profilesQuery(api));
  const plate = plates.data?.find((candidate) => candidate.id === plateId);
  if (plate !== undefined && profiles.data !== undefined) {
    return <FillPlate plate={plate} plates={plates.data ?? []} profiles={profiles.data} />;
  }
  const loading = plates.data === undefined || (plate !== undefined && profiles.data === undefined);
  return (
    <>
      <BackLink to="/plates">
        <Trans>Plates</Trans>
      </BackLink>
      {loading ? (
        <LoadState failed={plates.isError || profiles.isError}>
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

/** Downloads a version's project. */
async function readProject(api: Api, versionId: string): Promise<Uint8Array> {
  const { data, response } = await api.GET('/api/plate-versions/{id}/project', {
    params: { path: { id: versionId } },
    parseAs: 'arrayBuffer',
  });
  if (!response.ok) throw new ApiError('GET /api/plate-versions/{id}/project', response.status);
  return new Uint8Array(data as unknown as ArrayBuffer);
}

function FillPlate({
  plate,
  plates,
  profiles,
}: {
  plate: Plate;
  plates: readonly Plate[];
  profiles: readonly PrinterProfile[];
}) {
  const { t } = useLingui();
  const api = useApi();
  const tools = useFillTools();
  // The version the page began with: a newer one that arrives meanwhile must not throw work away.
  const [version] = useState(() => shownVersion(plate));
  const refusal = fillRefusal(version);
  const source = useQuery({
    queryKey: ['fill-source', tools?.session, version?.id],
    enabled: tools !== null && refusal === null,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    queryFn: async () => {
      const id = version?.id as string;
      const file = await readProject(api, id);
      return (tools as FillTools).engine.openSource(id, file, version?.project?.plate as number);
    },
  });
  const number = version?.number ?? 0;
  const parts = source.data?.ok === true ? source.data.value.parts : [];
  const first = partName(parts[0]?.name ?? '');
  return (
    <>
      <Link
        to="/plates/$plateId"
        params={{ plateId: plate.id }}
        className="inline-flex min-h-11 items-center gap-2 self-start text-muted no-underline hover:text-text"
      >
        <ArrowLeft size={16} aria-hidden="true" />
        {plate.name}
      </Link>
      <PageHeader
        title={t`Fill the bed`}
        summary={
          parts.length > 0 && (
            <span className="min-w-0 break-words">
              {parts.length === 1
                ? t`Part “${first}” from the project of version ${number}`
                : t({
                    message: plural(parts.length, {
                      one: `# different part from the project of version ${number}`,
                      other: `# different parts from the project of version ${number}`,
                    }),
                  })}
            </span>
          )
        }
      />
      {refusal !== null ? (
        <p className="m-0 text-muted">
          <FillRefusal reason={refusal} />
        </p>
      ) : source.data?.ok === true && tools !== null && version !== undefined ? (
        <Fill
          plate={plate}
          versionId={version.id}
          plates={plates}
          profiles={profiles}
          parts={parts}
          settings={source.data.value.settings}
          tools={tools}
        />
      ) : source.data?.ok === false ? (
        <Alert tone="error">
          <Problem problem={source.data.problem} />
        </Alert>
      ) : (
        <LoadState failed={source.isError}>
          <Trans>Reading the project…</Trans>
        </LoadState>
      )}
    </>
  );
}

function Problem({ problem }: { problem: ProjectProblem }) {
  switch (problem) {
    case 'too_large':
      return <Trans>The project is too large: unpacked, it takes more than 512 MB.</Trans>;
    case 'plate':
      return <Trans>The plate of this version has no parts in the project.</Trans>;
    default:
      return <Trans>The project is damaged. Save it again in the slicer and attach it anew.</Trans>;
  }
}

interface Row {
  profileId: string;
  isSelected: boolean;
  versionId: string;
}

function Fill({
  plate,
  versionId,
  plates,
  profiles,
  parts,
  settings,
  tools,
}: {
  plate: Plate;
  versionId: string;
  plates: readonly Plate[];
  profiles: readonly PrinterProfile[];
  parts: readonly SourcePart[];
  settings: SearchFor['settings'];
  tools: FillTools;
}) {
  const { t } = useLingui();
  const api = useApi();
  const { engine, searches, session } = tools;
  const models = useQuery(modelsQuery(api));
  const [how, setHow] = useState<How>('sets');
  const [perSet, setPerSet] = useState(() => parts.map(({ copies }) => copies));
  const [offered, setOffered] = useState(FIRST_COUNTS);
  const [wanted, setWanted] = useState<Wanted>({ counts: FIRST_COUNTS, most: true });
  const [spacing, setSpacing] = useState(SPACING);
  const [rows, setRows] = useState<Row[]>([
    { profileId: plate.printerProfileId, isSelected: true, versionId },
  ]);

  const chosen = rows.filter((row) => row.isSelected);
  const others = [...new Set(chosen.map((row) => row.versionId))].filter((id) => id !== versionId);
  const opened = useQueries({
    queries: others.map((id) => ({
      queryKey: ['fill-settings', session, id],
      staleTime: Number.POSITIVE_INFINITY,
      queryFn: async () => engine.openSettings(id, await readProject(api, id)),
    })),
  });
  /** The settings a version gives, or what became of its project. */
  function settingsOf(id: string): { state: SettingsState; settings?: SearchFor['settings'] } {
    if (id === versionId) return { state: 'ready', settings };
    const query = opened[others.indexOf(id)];
    if (query?.data !== undefined) {
      return query.data.ok
        ? { state: 'ready', settings: query.data.value }
        : { state: query.data.problem };
    }
    if (query?.error instanceof ApiError && query.error.status === 404) return { state: 'gone' };
    return { state: query?.isError === true ? 'failed' : 'loading' };
  }

  const groups = groupsOf(baseName(plate.name), parts, how, perSet);
  const profileOf = (id: string) => profiles.find((profile) => profile.id === id);
  /** The bed as the farm knows it: the profile's own one, such as a copy mode's half, or its model's. */
  const bedOf = (profile: PrinterProfile | undefined) =>
    profile?.bed ?? models.data?.find((model) => model.id === profile?.modelId)?.bed;
  const wants = new Map<string, { for: SearchFor; wanted: Wanted }>();
  const keyOf = (row: Row, group: (typeof groups)[number]) =>
    JSON.stringify([row.profileId, row.versionId, group.items, spacing]);
  for (const row of chosen) {
    const own = settingsOf(row.versionId).settings;
    if (own === undefined || models.isPending) continue;
    for (const group of groups) {
      const items = group.items.map(({ part, count }) => {
        const { footprint, height, filaments } = parts[part] as SourcePart;
        return { outline: footprint, height, filaments, count };
      });
      const farmBed = bedOf(profileOf(row.profileId)) ?? null;
      wants.set(keyOf(row, group), {
        for: { settings: own, farmBed, items, spacing },
        wanted,
      });
    }
  }
  // After every render: it does nothing when the wanted searches are the ones that run.
  useEffect(() => searches.update(wants));
  const views = useSyncExternalStore(searches.subscribe, searches.view);

  const resultsOf = (row: Row) =>
    groups.flatMap((group) => {
      const key = keyOf(row, group);
      const view = views.get(key);
      return view === undefined ? [] : [{ key, group, view }];
    });
  const results = chosen.flatMap((row) => resultsOf(row).map((result) => ({ row, ...result })));
  const widest = Math.max(1, ...results.map(({ view }) => view.bed?.bed.width ?? 0));
  const filled = results.flatMap(({ row, group, view }): FilledProject[] => {
    const counts = bedsOf(view.found, wanted);
    if (view.bed === null || counts.length === 0) return [];
    return [
      {
        name: group.name,
        printerProfileId: row.profileId,
        objects: group.items.map(({ part, count }) => ({ name: parts[part]?.name ?? '', count })),
        counts,
        request: {
          file: `${fillFileName([group.name, profileOf(row.profileId)?.name ?? ''])}.3mf`,
          versionId: row.versionId,
          parts: group.items.map(({ part }) => part),
          offset: view.bed.offset,
          beds: counts.map((count) => ({
            name: fillBedName(group.name, count),
            placements: view.found.beds.get(count) ?? [],
          })),
        },
      },
    ];
  });
  const searching = results.some(({ view }) => isRunning(view));

  const updateRow = (profileId: string, change: Partial<Row>) =>
    setRows((all) => all.map((row) => (row.profileId === profileId ? { ...row, ...change } : row)));

  const automatic = parts.some(
    ({ automaticBrim }, part) =>
      automaticBrim && groups.some((group) => group.items.some((item) => item.part === part)),
  );
  const sets = parts.length > 1 && how === 'sets';
  return (
    // The sections name the settings, so the fields' own labels step down.
    <InGroupContext value={true}>
      <div className="flex max-w-[80rem] flex-col gap-6">
        {parts.length > 1 && (
          <PartsSection
            parts={parts}
            how={how}
            onHow={setHow}
            perSet={perSet}
            onPerSet={setPerSet}
          />
        )}
        <Section
          title={sets ? t`How many sets on the bed` : t`How many parts on the bed`}
          divider={parts.length > 1}
        >
          <div className="flex flex-col justify-between gap-x-10 gap-y-4 desk:flex-row desk:items-start">
            <CountChoice
              offered={offered}
              wanted={wanted}
              onChange={setWanted}
              onAdd={(count) => {
                setOffered((all) => [...new Set([...all, count])].sort((a, b) => a - b));
                setWanted((now) => ({ ...now, counts: [...new Set([...now.counts, count])] }));
              }}
            />
            <div className="shrink-0 desk:max-w-72">
              <NumberField
                label={t`Space between parts, mm`}
                value={spacing}
                onChange={setSpacing}
                minValue={0}
                maxValue={50}
                step={0.5}
                incrementLabel={t`More space`}
                decrementLabel={t`Less space`}
                {...(automatic
                  ? {
                      description: t`The slicer decides on the brim here, so it is not counted. Leave more space if the parts get one.`,
                    }
                  : {})}
              />
            </div>
          </div>
        </Section>
        <Section
          title={t`Printers`}
          aside={
            <AddPrinter
              profiles={profiles.filter(
                (profile) => !rows.some((row) => row.profileId === profile.id),
              )}
              versionFor={(profileId) =>
                settingsVersions(plates, profileId, versionId)[0]?.version.id ?? null
              }
              onAdd={(profileId, id) =>
                setRows((all) => [...all, { profileId, isSelected: true, versionId: id }])
              }
            />
          }
        >
          <ul className="m-0 flex list-none flex-col p-0">
            {rows.map((row) => {
              const profile = profileOf(row.profileId);
              if (profile === undefined) return null;
              return (
                <PrinterRow
                  key={row.profileId}
                  profile={profile}
                  bed={bedOf(profile)}
                  isSelected={row.isSelected}
                  onSelect={(isSelected) => updateRow(row.profileId, { isSelected })}
                  versions={settingsVersions(plates, row.profileId, versionId)}
                  versionId={row.versionId}
                  onVersion={(id) => updateRow(row.profileId, { versionId: id })}
                  settings={settingsOf(row.versionId).state}
                  results={row.isSelected ? resultsOf(row) : []}
                  parts={parts}
                  wanted={wanted}
                  widest={widest}
                  searches={searches}
                />
              );
            })}
          </ul>
          {results.some(({ view }) => !view.dense) && (
            <Alert tone="info">
              <Trans>
                This browser could not run the denser search, so more parts may fit than it found.
              </Trans>
            </Alert>
          )}
        </Section>
        <DownloadSection
          archive={`${fillFileName([baseName(plate.name)])}.zip`}
          versionId={versionId}
          projects={filled}
          searching={searching}
          write={engine.write}
        />
      </div>
    </InGroupContext>
  );
}

const isRunning = ({ state }: SearchView) => state === 'waiting' || state === 'searching';

function PartsSection({
  parts,
  how,
  onHow,
  perSet,
  onPerSet,
}: {
  parts: readonly SourcePart[];
  how: How;
  onHow: (how: How) => void;
  perSet: readonly number[];
  onPerSet: (perSet: number[]) => void;
}) {
  const { t } = useLingui();
  const empty = perSet.every((count) => count === 0);
  return (
    <Section title={t`Parts on the bed`} divider={false}>
      <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
        <SegmentedControl
          layout="stacked"
          label={t`How to fill`}
          options={[
            { id: 'sets', label: t`Together, in sets` },
            { id: 'each', label: t`Each on its own` },
          ]}
          value={how}
          onChange={onHow}
        />
        {how === 'sets' &&
          parts.map(({ name }, part) => {
            const label = partName(name);
            return (
              <NumberField
                // biome-ignore lint/suspicious/noArrayIndexKey: two parts may have one name
                key={part}
                label={label}
                value={perSet[part] ?? 0}
                onChange={(count) =>
                  onPerSet(perSet.map((other, index) => (index === part ? count : other)))
                }
                minValue={0}
                maxValue={MOST}
                incrementLabel={t`One more ${label}`}
                decrementLabel={t`One less ${label}`}
              />
            );
          })}
      </div>
      <p className="m-0 max-w-prose text-meta text-muted">
        {how === 'each' ? (
          <Trans>Every part gets projects of its own.</Trans>
        ) : empty ? (
          <Trans>Every part has 0, so there is nothing to lay out.</Trans>
        ) : (
          <Trans>This many of each part make one set. With 0 a part stays off the bed.</Trans>
        )}
      </p>
    </Section>
  );
}

const MENU_ITEM = 'popup-item flex-col items-stretch justify-center py-1.5';

/** The profiles that can still be added; one without a project says what to do about it. */
function AddPrinter({
  profiles,
  versionFor,
  onAdd,
}: {
  profiles: readonly PrinterProfile[];
  versionFor: (profileId: string) => string | null;
  onAdd: (profileId: string, versionId: string) => void;
}) {
  const { t } = useLingui();
  if (profiles.length === 0) return null;
  const without = profiles.filter((profile) => versionFor(profile.id) === null);
  return (
    <MenuTrigger>
      <Button>
        <Add size={16} aria-hidden="true" />
        <Trans>Add a printer</Trans>
      </Button>
      <Popover
        placement="bottom end"
        className="popup w-80 max-w-[calc(100vw-2rem)] overflow-auto p-1"
      >
        <Menu
          aria-label={t`Add a printer`}
          className="outline-none"
          disabledKeys={without.map((profile) => profile.id)}
          onAction={(key) => {
            const id = versionFor(String(key));
            if (id !== null) onAdd(String(key), id);
          }}
        >
          {profiles.map((profile) => (
            <MenuItem
              key={profile.id}
              id={profile.id}
              textValue={profile.name}
              className={MENU_ITEM}
            >
              <Text slot="label">{profile.name}</Text>
              {without.includes(profile) && (
                <Text slot="description" className="text-meta text-muted">
                  <Trans>
                    No project for this profile yet. Send any plate for it from OrcaSlicer.
                  </Trans>
                </Text>
              )}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/** A project ready to be written, with what the farm needs to give its beds plates. */
interface FilledProject {
  name: string;
  printerProfileId: string;
  /** The objects of one set, by their names in the source project. */
  objects: Array<{ name: string; count: number }>;
  counts: number[];
  request: ProjectRequest;
}

type PlateOfBed = { plateId: string; plateName: string; made: boolean };

interface Made {
  url: string;
  name: string;
  beds: number;
  /** The plates its beds go to; empty when only the projects were asked for. */
  plates: PlateOfBed[];
}

const linkOf = (bytes: Uint8Array<ArrayBuffer>, type: string) =>
  URL.createObjectURL(new Blob([bytes], { type }));

/**
 * Asks the farm for a plate for every bed. The projects come back under the names the farm gave
 * them, which is how it knows a bed that is sent.
 */
async function givePlates(
  api: Api,
  versionId: string,
  projects: readonly FilledProject[],
): Promise<Array<{ request: ProjectRequest; plates: PlateOfBed[] }>> {
  const { data, error, response } = await api.POST('/api/plates/fill', {
    body: { versionId, projects: projects.map(({ request: _, ...project }) => project) },
  });
  if (data === undefined) {
    throw new NoPlates(errorMessage(error) ?? `POST /api/plates/fill ${response.status}`);
  }
  return projects.map(({ request }, index) => {
    const given = data.projects[index];
    if (given === undefined) throw new NoPlates('POST /api/plates/fill');
    return {
      request: {
        ...request,
        file: `${given.fileName}.3mf`,
        beds: request.beds.map((bed, at) => ({ ...bed, name: given.beds[at]?.name ?? bed.name })),
      },
      plates: given.beds,
    };
  });
}

/** The farm made no plates; the message says why. */
class NoPlates extends Error {}

/** Makes the projects of the beds found so far and downloads them; asks before they are lost. */
function DownloadSection({
  archive,
  versionId,
  projects,
  searching,
  write,
}: {
  archive: string;
  versionId: string;
  projects: FilledProject[];
  searching: boolean;
  write: (requests: ProjectRequest[]) => Promise<Written>;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const mayMake = me != null && can(me, 'catalog.manage') && can(me, 'files.confirm');
  const [wanted, setWanted] = useState<'plates' | 'files'>('plates');
  const plates = mayMake && wanted === 'plates';
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<'write' | { noPlates: string } | null>(null);
  const [made, setMade] = useState<Made[]>([]);
  const [taken, setTaken] = useState('');
  const urls = useRef<string[]>([]);
  useEffect(
    () => () => {
      for (const url of urls.current) URL.revokeObjectURL(url);
    },
    [],
  );
  const requests = projects.map(({ request }) => request);
  const beds = requests
    .map((request) => [request.file, ...request.beds.map((bed) => bed.name)].join('/'))
    .join('|');
  const unsaved = beds === '' ? searching : beds !== taken;
  const blocker = useBlocker({
    shouldBlockFn: () => unsaved,
    enableBeforeUnload: () => unsaved,
    withResolver: true,
  });

  async function download() {
    setPending(true);
    setFailed(null);
    try {
      const given = plates
        ? await givePlates(api, versionId, projects)
        : requests.map((request) => ({ request, plates: [] }));
      if (plates) void queryClient.invalidateQueries({ queryKey: PLATES_KEY });
      const { files, archive: zip } = await write(given.map(({ request }) => request));
      for (const url of urls.current) URL.revokeObjectURL(url);
      const next = files.map(({ name, bytes }, index) => ({
        name,
        url: linkOf(bytes, 'model/3mf'),
        beds: given[index]?.request.beds.length ?? 0,
        plates: given[index]?.plates ?? [],
      }));
      const whole = zip === null ? next[0]?.url : linkOf(zip, 'application/zip');
      urls.current = [...next.map(({ url }) => url), ...(zip === null ? [] : [whole as string])];
      const link = document.createElement('a');
      link.href = whole as string;
      link.download = zip === null ? (next[0]?.name as string) : archive;
      link.click();
      setMade(next);
      setTaken(beds);
    } catch (error) {
      setFailed(error instanceof NoPlates ? { noPlates: error.message } : 'write');
    }
    setPending(false);
  }

  const example = requests[0]?.beds.at(-1)?.name;
  return (
    <Section title={mayMake ? t`What to do` : t`Projects for the slicer`}>
      {mayMake && (
        <div className="max-w-prose">
          <ChoiceCards
            label={t`What to do`}
            labelHidden
            options={[
              {
                id: 'plates',
                label: t`Create plates and download the projects`,
                description:
                  example === undefined
                    ? t`Every bed gets a plate on the farm, and a bed sent from OrcaSlicer goes into its plate by itself.`
                    : t`Every bed gets a plate on the farm, such as “${example}”, and a bed sent from OrcaSlicer goes into its plate by itself. A bed that has a plate already gets no second one.`,
              },
              {
                id: 'files',
                label: t`Only download the projects`,
                description: t`Nothing changes on the farm.`,
              },
            ]}
            value={wanted}
            onChange={setWanted}
          />
        </div>
      )}
      <div className="flex flex-col items-start gap-2">
        <Button
          variant="brass"
          isDisabled={requests.length === 0}
          isPending={pending}
          onPress={() => void download()}
        >
          {!pending && <Download size={16} aria-hidden="true" />}
          {plates
            ? requests.length < 2
              ? t`Create plates and download the project`
              : t({
                  message: plural(requests.length, {
                    one: 'Create plates and download # project',
                    other: 'Create plates and download # projects',
                  }),
                })
            : requests.length < 2
              ? t`Download the project`
              : t({
                  message: plural(requests.length, {
                    one: 'Download # project',
                    other: 'Download # projects',
                  }),
                })}
        </Button>
        <p className="m-0 max-w-prose text-meta text-muted">
          {requests.length === 0 ? (
            <Trans>There is no bed to put into a project yet.</Trans>
          ) : searching ? (
            <Trans>A search is still running. The project gets the beds found so far.</Trans>
          ) : plates ? (
            <Trans>
              Open a project in OrcaSlicer, slice its beds and send them with the farm’s plugin.
              Keep the names of the file and its beds: the farm knows a bed by them.
            </Trans>
          ) : (
            <Trans>
              Open a project in OrcaSlicer, slice its beds and send them to the farm as usual.
            </Trans>
          )}
        </p>
      </div>
      {failed === 'write' && (
        <Alert tone="error">
          <Trans>The browser could not make the projects. Try again with fewer printers.</Trans>
        </Alert>
      )}
      {failed !== null && failed !== 'write' && (
        <Alert tone="error">
          {failed.noPlates}{' '}
          <Trans>No plates were created. The projects can still be downloaded without them.</Trans>
        </Alert>
      )}
      {made.length > 0 && <MadeProjects made={made} />}
      <ConfirmDialog
        title={t`Leave without the projects?`}
        isOpen={blocker.status === 'blocked'}
        onClose={() => blocker.reset?.()}
        confirmLabel={t`Leave`}
        dismissLabel={t`Stay`}
        onConfirm={async () => {
          blocker.proceed?.();
          return null;
        }}
      >
        <Trans>The beds found here are kept only while this page is open.</Trans>
      </ConfirmDialog>
    </Section>
  );
}

/** What was made: every project with a download of its own and the plates its beds go to. */
function MadeProjects({ made }: { made: readonly Made[] }) {
  const { t } = useLingui();
  const plates = made.flatMap((project) => project.plates);
  const fresh = plates.filter((plate) => plate.made).length;
  const kept = plates.length - fresh;
  return (
    <div className="flex flex-col gap-2">
      {plates.length > 0 && (
        <p role="status" className="m-0">
          {fresh === 0
            ? t`Every bed has a plate on the farm already.`
            : t({
                message: plural(fresh, {
                  one: '# plate was created on the farm.',
                  other: '# plates were created on the farm.',
                }),
              })}
          {fresh > 0 && kept > 0 && (
            <>
              {' '}
              {t({
                message: plural(kept, {
                  one: '# bed goes to a plate that was there.',
                  other: '# beds go to plates that were there.',
                }),
              })}
            </>
          )}
        </p>
      )}
      <ul className="m-0 flex list-none flex-col p-0">
        {made.map(({ name, url, beds: count, plates: own }) => (
          <li
            key={url}
            className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-rule border-t py-2"
          >
            <span className="flex min-w-0 flex-col">
              <span className="mono break-all">{name}</span>
              {own.length === 0 ? (
                <span className="text-meta text-muted">
                  {t({ message: plural(count, { one: '# bed', other: '# beds' }) })}
                </span>
              ) : (
                <span className="flex flex-wrap gap-x-4">
                  {own.map(({ plateId, plateName }) => (
                    <Link
                      key={plateId}
                      to="/plates/$plateId"
                      params={{ plateId }}
                      className="inline-flex min-h-11 items-center text-brass-hi no-underline hover:underline"
                    >
                      {plateName}
                    </Link>
                  ))}
                </span>
              )}
            </span>
            <a
              href={url}
              download={name}
              aria-label={t`Download ${name}`}
              className={buttonClass('plain')}
            >
              <Download size={16} aria-hidden="true" />
              <Trans>Download</Trans>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
