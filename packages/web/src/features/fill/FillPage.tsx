import { ArrowLeft, Download } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import type { FillComputeAt } from '@plastic-barrel/core';
import { fillBedName, fillFileName, PART_NAME_MAX, projectObjectName } from '@plastic-barrel/core';
import {
  type BarePrinter,
  bareId,
  bedsOf,
  MOST,
  NOTHING,
  type Opened,
  type PartRoom,
  type PlacedAs,
  type ProjectFile,
  type ProjectProblem,
  type ProjectRequest,
  type SavedSearch,
  type SearchFor,
  type SearchView,
  type SourcePart,
  type VersionSettings,
  type Wanted,
} from '@plastic-barrel/fill';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { type Api, ApiError, errorMessage, type PrinterProfile, useApi } from '../../app/api.ts';
import { modelsQuery, profilesQuery } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { BackLink, LoadState } from '../production/bits.tsx';
import { shownVersion } from '../production/currentVersion.ts';
import {
  PLATES_KEY,
  type Plate,
  partsQuery,
  platesQuery,
  productsQuery,
} from '../production/queries.ts';
import { CountChoice } from './CountChoice.tsx';
import { type Compute, storeCompute, storedCompute } from './computeMemory.ts';
import type { Engine, Written } from './engine.ts';
import { FillRefusal } from './FillRefusal.tsx';
import {
  askOf,
  choicesOf,
  type FillJob,
  foundOf,
  isRunning,
  keyOf,
  savedOf,
  searchesOf,
} from './job.ts';
import { keepProject } from './keepProject.ts';
import { PrinterRow, type SettingsState } from './PrinterRow.tsx';
import { storedPlacedAs, storePlacedAs } from './placedAsMemory.ts';
import {
  fillRefusal,
  groupsOf,
  type How,
  joined,
  type NamedPart,
  namedParts,
  partName,
  partSet,
  platesToFill,
  profilesByModel,
  projectNames,
  settingsVersions,
} from './plan.ts';
import { ServerState } from './ServerState.tsx';
import { type FillTools, useFillTools } from './useFillTools.ts';
import { fillQuery, type ServerFill, useServerFill } from './useServerFill.ts';

const FIRST_COUNTS = [1, 5, 10, 20];
const SPACING = 2;

/**
 * The page that fills beds with the parts of a plate and makes slicer projects of them. With
 * `partId` a person came for that part: only it is laid out, and the plate can be changed.
 */
export function FillPage({ plateId, partId }: { plateId: string; partId?: string | undefined }) {
  const api = useApi();
  const plates = useQuery(platesQuery(api));
  const profiles = useQuery(profilesQuery(api));
  // They order the printers, which must not move about once they are shown.
  const models = useQuery(modelsQuery(api));
  const plate = plates.data?.find((candidate) => candidate.id === plateId);
  if (plate !== undefined && profiles.data !== undefined && !models.isPending) {
    return (
      <FillPlate
        plate={plate}
        plates={plates.data ?? []}
        profiles={profiles.data}
        partId={partId}
      />
    );
  }
  const loading =
    plates.data === undefined ||
    (plate !== undefined && (profiles.data === undefined || models.isPending));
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
  partId,
}: {
  plate: Plate;
  plates: readonly Plate[];
  profiles: readonly PrinterProfile[];
  partId: string | undefined;
}) {
  const { t } = useLingui();
  const api = useApi();
  const navigate = useNavigate();
  // The way back stays when the person goes on to choose the parts themselves.
  const [cameFor] = useState(partId);
  const partsOfFarm = useQuery(partsQuery(api));
  const farmParts = partsOfFarm.data ?? [];
  const wantedPart = farmParts.find((part) => part.id === cameFor);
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
  const me = useMe().data;
  const mayUseServer = me != null && can(me, 'files.upload');
  const server = useQuery({ ...fillQuery(api, plate.id), enabled: mayUseServer });
  // Without an answer the browser computes, as for someone who may not use the server.
  const known = !mayUseServer || server.data !== undefined || server.isError;
  const number = version?.number ?? 0;
  const parts = source.data?.ok === true ? source.data.value.parts : [];
  const first = partName(parts[0]?.name ?? '');
  const choosing = partId !== undefined && parts.length > 1;
  const objects = useQuery({
    queryKey: ['version-objects', version?.id],
    enabled: source.data?.ok === true,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/plate-versions/{id}/objects', {
        params: { path: { id: version?.id as string } },
      });
      if (data === undefined) {
        throw new ApiError('GET /api/plate-versions/{id}/objects', response.status);
      }
      return data;
    },
  });
  const confirmed = { objects: objects.data ?? [], yields: version?.yields ?? {} };
  /** How many of each part to lay out for the person's part; null when it is not known which it is. */
  const only = choosing ? partSet(parts, partId, confirmed) : undefined;
  const sources = cameFor === undefined ? [] : platesToFill(plates, cameFor).plates;
  const plateName = plate.name;
  const backLink =
    'inline-flex min-h-11 items-center gap-2 self-start text-muted no-underline hover:text-text';
  return (
    <>
      {cameFor !== undefined && wantedPart !== undefined ? (
        <Link to="/parts/$partId" params={{ partId: cameFor }} className={backLink}>
          <ArrowLeft size={16} aria-hidden="true" />
          {wantedPart.name}
        </Link>
      ) : (
        <Link to="/plates/$plateId" params={{ plateId: plate.id }} className={backLink}>
          <ArrowLeft size={16} aria-hidden="true" />
          {plate.name}
        </Link>
      )}
      <PageHeader
        title={t`Fill the bed`}
        summary={
          parts.length > 0 &&
          sources.length < 2 && (
            <span className="min-w-0 break-words">
              {cameFor !== undefined
                ? t`From the plate “${plateName}”, version ${number}`
                : parts.length === 1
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
      {sources.length > 1 && (
        <Select
          layout="stacked"
          className="desk:w-96"
          label={t`Take the part from`}
          options={sources.map(({ plate: from, version: own }) => ({
            id: from.id,
            label: t`${from.name}, version ${own.number}`,
            line: profiles.find((profile) => profile.id === from.printerProfileId)?.name ?? '',
          }))}
          value={plate.id}
          onChange={(id) =>
            void navigate({
              to: '/plates/$plateId/fill',
              params: { plateId: id },
              search: { part: cameFor as string },
              replace: true,
            })
          }
        />
      )}
      {refusal !== null ? (
        <p className="m-0 text-muted">
          <FillRefusal reason={refusal} />
        </p>
      ) : source.data?.ok === true &&
        tools !== null &&
        version !== undefined &&
        known &&
        !objects.isPending &&
        !partsOfFarm.isPending ? (
        <Fill
          plate={plate}
          versionId={version.id}
          plates={plates}
          profiles={profiles}
          parts={parts}
          named={namedParts(parts, farmParts, confirmed)}
          farmParts={farmParts}
          source={source.data.value}
          tools={tools}
          computeAt={server.data?.computeAt ?? 'browser'}
          job={server.data?.job ?? null}
          only={only}
          wantedPart={wantedPart?.name ?? ''}
          onParts={() => {
            // A reload then keeps the person's own choice of parts.
            if (partId === undefined) return;
            const params = { plateId: plate.id };
            void navigate({ to: '/plates/$plateId/fill', params, search: {}, replace: true });
          }}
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
  /** Null for a project without settings. */
  versionId: string | null;
}

function Fill({
  plate,
  versionId,
  plates,
  profiles,
  parts,
  named,
  farmParts,
  source,
  tools,
  computeAt,
  job,
  only,
  wantedPart,
  onParts,
}: {
  plate: Plate;
  versionId: string;
  plates: readonly Plate[];
  profiles: readonly PrinterProfile[];
  parts: readonly SourcePart[];
  /** The same parts as the farm knows them. */
  named: readonly NamedPart[];
  /** All parts of the farm. */
  farmParts: ReadonlyArray<{ id: string; name: string }>;
  /** The settings of the source's own project. */
  source: VersionSettings;
  tools: FillTools;
  /** Where the farm lets this person compute. */
  computeAt: FillComputeAt;
  /** The person's job on the server for this plate. */
  job: FillJob | null;
  /**
   * How many of each part to begin with, for a person who came for one part; null when the farm
   * does not know which of them it is.
   */
  only: number[] | null | undefined;
  /** The name of that part on the farm. */
  wantedPart: string;
  /** The person chose the parts themselves. */
  onParts: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const { engine, searches, session } = tools;
  const models = useQuery(modelsQuery(api));
  // A job of this version is what the page opens with, as its person left it, unless they came for
  // a part it does not lay out by itself.
  const [begun] = useState(() => {
    if (computeAt === 'browser' || job?.versionId !== versionId) return null;
    if (only != null && !job.request.groups.some(({ items }) => holdsOnly(items, only)))
      return null;
    const choices = choicesOf(job, parts);
    return choices === null ? null : { job, choices };
  });
  const before = begun?.choices;
  // A search that its person took to the browser goes on there.
  const [chosenPlace, setChosenPlace] = useState<Compute>(() => {
    const stored = storedCompute();
    if (begun === null) return stored ?? 'browser';
    return begun.job.state === 'interrupted' && stored === 'browser' ? 'browser' : 'server';
  });
  /** What the browser had found when the person moved the search to the server. */
  const [brought, setBrought] = useState<ReadonlyMap<string, SearchView>>(new Map());
  const onServer = (computeAt === 'choose' ? chosenPlace : computeAt) === 'server';
  const [how, setHow] = useState<How>(before?.how ?? 'sets');
  const [laidOut, setLaidOut] = useState<LaidOut[]>(() => {
    const first = before?.perSet ?? only;
    return parts.map(({ copies }, part) => ({
      isTicked: first?.[part] !== 0,
      perSet: first?.[part] || copies,
    }));
  });
  const defaults = projectNames(named, [], farmParts);
  /** Which of the default names are those of parts in the catalog. */
  const inCatalog = named.map(({ partId }) => farmParts.some(({ id }) => id === partId));
  /** The names the person gave the parts; null for a part that keeps its own. */
  const [typed, setTyped] = useState<Array<string | null>>(() =>
    defaults.map((name, part) => {
      const own = before?.names?.[part] ?? '';
      return own === '' || own === name ? null : own;
    }),
  );
  /** What the projects call the parts, and what their beds are named after. */
  const names = projectNames(named, typed, farmParts);
  const rename = (part: number, text: string) => {
    const name = projectObjectName(text);
    const own = name === '' || name === defaults[part] ? null : name;
    setTyped((all) => all.map((other, at) => (at === part ? own : other)));
  };
  const [offered, setOffered] = useState(() =>
    sorted([...FIRST_COUNTS, ...(before?.wanted.counts ?? [])]),
  );
  const [wanted, setWanted] = useState<Wanted>(
    before?.wanted ?? { counts: FIRST_COUNTS, most: true },
  );
  const [spacing, setSpacing] = useState(before?.spacing ?? SPACING);
  const [placedAs, setPlacedAs] = useState(storedPlacedAs);
  /** The printers the person has ticked or changed; the others are as `rowOf` makes them. */
  const [touched, setTouched] = useState<Row[]>(() => {
    const own = { profileId: plate.printerProfileId, versionId };
    return [
      { ...own, isSelected: false },
      ...(before?.printers ?? [own]).map((printer) => ({ ...printer, isSelected: true })),
    ];
  });
  const versionsOf = new Map(
    profiles.map(({ id }) => [id, settingsVersions(plates, id, versionId)] as const),
  );
  const byModel = profilesByModel(
    profiles,
    models.data ?? [],
    plate.printerProfileId,
    (id) => (versionsOf.get(id)?.length ?? 0) > 0,
  );
  const rowOf = ({ id }: PrinterProfile): Row =>
    touched.findLast(({ profileId }) => profileId === id) ?? {
      profileId: id,
      isSelected: false,
      versionId: versionsOf.get(id)?.[0]?.version.id ?? null,
    };
  const rows = byModel.flat().map(rowOf);
  const chosen = rows.filter((row) => row.isSelected);
  const profileOf = (id: string) => profiles.find((profile) => profile.id === id);
  /** The bed as the farm knows it: the profile's own one, such as a copy mode's half, or its model's. */
  const bedOf = (profile: PrinterProfile | undefined) =>
    profile?.bed ?? models.data?.find((model) => model.id === profile?.modelId)?.bed;
  /** What the farm knows of a printer without settings; null when it does not know the bed. */
  function bareOf({ profileId }: Row): BarePrinter | null {
    const profile = profileOf(profileId);
    const bed = bedOf(profile);
    if (profile === undefined || bed === undefined) return null;
    return { bed, nozzles: profile.nozzleDiameters };
  }
  /** What the engine knows the settings of a printer by. */
  function settingsId(row: Row): string | null {
    const printer = bareOf(row);
    return row.versionId ?? (printer && bareId(printer));
  }
  const opens = new Map<string, () => Promise<Opened<VersionSettings>>>();
  for (const row of chosen) {
    const id = row.versionId;
    const printer = bareOf(row);
    if (id === null) {
      if (printer === null) continue;
      opens.set(bareId(printer), async () => ({ ok: true, value: await engine.openBare(printer) }));
      // The server opens the projects itself.
    } else if (!onServer && id !== versionId) {
      const own = versionsOf.get(row.profileId)?.find(({ version }) => version.id === id);
      const number = own?.version.project?.plate ?? null;
      opens.set(id, async () => engine.openSettings(id, await readProject(api, id), number));
    }
  }
  const opened = useQueries({
    queries: [...opens].map(([id, queryFn]) => ({
      queryKey: ['fill-settings', session, id],
      staleTime: Number.POSITIVE_INFINITY,
      queryFn,
    })),
  });
  /** The settings a printer gets, or what became of the project that gives them. */
  function settingsOf(row: Row): { state: SettingsState; own?: VersionSettings } {
    const id = settingsId(row);
    if (id === versionId) return { state: 'ready', own: source };
    if (id === null) return { state: 'failed' };
    const query = opened[[...opens.keys()].indexOf(id)];
    if (query?.data !== undefined) {
      return query.data.ok
        ? { state: 'ready', own: query.data.value }
        : { state: query.data.problem };
    }
    if (query?.error instanceof ApiError && query.error.status === 404) return { state: 'gone' };
    return { state: query?.isError === true ? 'failed' : 'loading' };
  }

  const products = useQuery(productsQuery(api)).data ?? [];
  const counts = laidOut.map(({ isTicked, perSet }) => (isTicked ? perSet : 0));
  const groups = groupsOf(
    named.map(({ partId }, part) => ({ name: names[part] as string, partId })),
    how,
    counts,
    products,
  );
  const server = useServerFill(
    plate.id,
    askOf(versionId, groups, { wanted, spacing, printers: chosen, names }),
    onServer,
    begun?.job ?? null,
    {
      found: chosen.flatMap((row) =>
        groups.flatMap(({ items }, group) => {
          const view = brought.get(keyOf(row, items, spacing));
          return view === undefined ? [] : [foundOf(row, group, view, wanted)];
        }),
      ),
      onTaken: () => setBrought(new Map()),
    },
  );
  /** What is known of a search from the other place. */
  const knownOf = (key: string) => brought.get(key) ?? server.searches.get(key)?.view;
  const wants = new Map<string, { for: SearchFor; wanted: Wanted; saved?: SavedSearch }>();
  for (const row of onServer ? [] : chosen) {
    const own = settingsOf(row).own;
    if (own === undefined || models.isPending) continue;
    for (const group of groups) {
      const items = group.items.map(({ part, count }) => {
        const { height } = parts[part] as SourcePart;
        const { footprint, filaments } = own.parts[part] as PartRoom;
        return { outline: footprint, height, filaments, count };
      });
      const farmBed = bedOf(profileOf(row.profileId)) ?? null;
      const key = keyOf(row, group.items, spacing);
      const found = knownOf(key);
      wants.set(key, {
        for: { settings: own.settings, farmBed, items, spacing },
        wanted,
        ...(found === undefined ? {} : { saved: savedOf(found, wanted) }),
      });
    }
  }
  // After every render: it does nothing when the wanted searches are the ones that run.
  useEffect(() => searches.update(wants));
  const views = useSyncExternalStore(searches.subscribe, searches.view);

  const resultsOf = (row: Row) =>
    groups.flatMap((group) => {
      const key = keyOf(row, group.items, spacing);
      if (onServer) {
        const problem = server.searches.get(key)?.problem;
        return problem ? [] : [{ key, group, view: knownOf(key) ?? WAITING }];
      }
      const view = views.get(key);
      return view === undefined ? [] : [{ key, group, view }];
    });
  /** What became of a printer's settings, in the browser or on the server. */
  function settingsState(row: Row): SettingsState {
    if (!onServer) return settingsOf(row).state;
    const problems = groups.map(
      ({ items }) => server.searches.get(keyOf(row, items, spacing))?.problem,
    );
    return (problems.find((problem) => problem != null) as SettingsState | undefined) ?? 'ready';
  }
  const results = chosen.flatMap((row) => resultsOf(row).map((result) => ({ row, ...result })));
  const widest = Math.max(1, ...results.map(({ view }) => view.bed?.bed.width ?? 0));
  const filled = results.flatMap(({ row, key, group, view }): FilledProject[] => {
    const counts = bedsOf(view.found, wanted);
    const printer = profileOf(row.profileId)?.name ?? '';
    if (view.bed === null || counts.length === 0) return [];
    return [
      {
        key,
        name: group.name,
        printer,
        printerProfileId: row.profileId,
        isBare: row.versionId === null,
        objects: group.items.map(({ part, count }) => {
          const name = parts[part]?.name ?? '';
          const own = names[part] as string;
          return { name, count, ...(own === name ? {} : { renamedTo: own }) };
        }),
        isRenamed: group.items.some(({ part }) => names[part] !== defaults[part]),
        counts,
        request: {
          file: `${fillFileName([group.name, printer])}.3mf`,
          versionId: settingsId(row) ?? '',
          parts: group.items.map(({ part }) => part),
          names: group.items.map(({ part }) => names[part] as string),
          as: placedAs,
          offset: view.bed.offset,
          beds: counts.map((count) => ({
            name: fillBedName(group.name, count, printer),
            placements: view.found.beds.get(count) ?? [],
          })),
        },
      },
    ];
  });
  const searching = results.some(({ view }) => isRunning(view));
  const write = (projects: readonly FilledProject[]) =>
    onServer
      ? writeOnServer(api, server, engine, projects)
      : engine.write(projects.map(({ request }) => request));

  const updateRow = (row: Row, change: Partial<Row>) =>
    setTouched((all) => [
      ...all.filter(({ profileId }) => profileId !== row.profileId),
      { ...row, ...change },
    ]);

  // What the settings of another file make of the parts is not known here when the server opens it.
  const rooms = [
    ...(onServer ? [source] : []),
    ...chosen.flatMap((row) => settingsOf(row).own ?? []),
  ];
  const automatic = rooms.some((own) =>
    groups.some(({ items }) => items.some(({ part }) => own.parts[part]?.automaticBrim === true)),
  );
  const [group] = groups;
  const alone = groups.length === 1 && group?.items.length === 1 && group.items[0]?.count === 1;
  const sets = parts.length > 1 && how === 'sets' && !alone;
  return (
    // The sections name the settings, so the fields' own labels step down.
    <InGroupContext value={true}>
      <div className="flex max-w-[80rem] flex-col gap-6">
        {parts.length === 1 ? (
          <div className="max-w-96">
            <NameField
              label={t`Name of the part in the project`}
              name={names[0] as string}
              own={defaults[0] as string}
              inCatalog={inCatalog[0] === true}
              onName={(name) => rename(0, name)}
            />
          </div>
        ) : (
          <PartsSection
            names={names}
            defaults={defaults}
            inCatalog={inCatalog}
            onName={rename}
            how={how}
            onHow={(next) => {
              setHow(next);
              onParts();
            }}
            laidOut={laidOut}
            onLaidOut={(next) => {
              setLaidOut(next);
              onParts();
            }}
            unknown={only === null ? wantedPart : null}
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
                setOffered((all) => sorted([...all, count]));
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
            computeAt === 'choose' && (
              <SegmentedControl
                layout="stacked"
                label={t`Compute`}
                options={[
                  { id: 'browser', label: t`In the browser` },
                  { id: 'server', label: t`On the server` },
                ]}
                value={chosenPlace}
                onChange={(place) => {
                  setChosenPlace(place);
                  if (place === 'server') setBrought(views);
                  storeCompute(place);
                }}
              />
            )
          }
        >
          {onServer && <ServerState server={server} mayChoose={computeAt === 'choose'} />}
          <ul className="m-0 flex list-none flex-col divide-y divide-rule p-0">
            {byModel.map((group) => {
              const [first] = group;
              const model = models.data?.find(({ id }) => id === first?.modelId);
              const printers = group.map((profile) => {
                const row = rowOf(profile);
                return (
                  <PrinterRow
                    key={profile.id}
                    profile={profile}
                    bed={bedOf(profile)}
                    isSelected={row.isSelected}
                    onSelect={(isSelected) => updateRow(row, { isSelected })}
                    versions={versionsOf.get(profile.id) ?? []}
                    versionId={row.versionId}
                    onVersion={(id) => updateRow(row, { versionId: id })}
                    settings={settingsState(row)}
                    results={row.isSelected ? resultsOf(row) : []}
                    parts={parts}
                    wanted={wanted}
                    widest={widest}
                    onEnough={(key) => {
                      const project = server.searches.get(key)?.project;
                      if (!onServer) searches.enough(key);
                      else if (project !== undefined) server.enough(project);
                    }}
                    onMore={(key) => {
                      const project = server.searches.get(key)?.project;
                      if (!onServer) searches.more(key);
                      else if (project !== undefined) server.more(project);
                    }}
                  />
                );
              });
              // The name of its only profile says which model it is.
              if (group.length === 1) return printers;
              return (
                <li key={first?.modelId} className="flex flex-col gap-1 pt-3 pb-1 first:pt-0">
                  {model !== undefined && (
                    <h3 className="m-0 font-medium text-body text-muted">{model.name}</h3>
                  )}
                  <ul aria-label={model?.name} className="m-0 list-none p-0">
                    {printers}
                  </ul>
                </li>
              );
            })}
          </ul>
          {results.some(({ view }) => !view.dense) && (
            <Alert tone="info">
              {onServer ? (
                <Trans>
                  The server could not run the denser search, so more parts may fit than it found.
                </Trans>
              ) : (
                <Trans>
                  This browser could not run the denser search, so more parts may fit than it found.
                </Trans>
              )}
            </Alert>
          )}
        </Section>
        <DownloadSection
          versionId={versionId}
          projects={filled}
          searching={searching}
          isEmpty={groups.length === 0}
          write={write}
          keepsBeds={onServer}
          placedAs={placedAs}
          onPlacedAs={(as) => {
            setPlacedAs(as);
            storePlacedAs(as);
          }}
        />
      </div>
    </InGroupContext>
  );
}

/** What a person chose for one part of the source. */
interface LaidOut {
  isTicked: boolean;
  /** Copies in one set, also while it is not ticked. */
  perSet: number;
}

/** Whether a set holds the parts that `only` counts, and no others. */
const holdsOnly = (items: ReadonlyArray<{ part: number }>, only: readonly number[]) =>
  items.length === only.filter((count) => count > 0).length &&
  items.every(({ part }) => (only[part] ?? 0) > 0);

const sorted = (counts: number[]) => [...new Set(counts)].sort((a, b) => a - b);

/** A search the server has not been asked for yet. */
const WAITING: SearchView = {
  state: 'waiting',
  found: NOTHING,
  bed: null,
  refusal: null,
  dense: true,
};

/** Has the server write the projects, one after another. */
async function writeOnServer(
  api: Api,
  server: ServerFill,
  engine: Engine,
  projects: readonly FilledProject[],
): Promise<Written> {
  const files: ProjectFile[] = [];
  // It writes the names of the parts that its job has.
  const job = await server.settled();
  const searches = job === null ? new Map<string, never>() : searchesOf(job);
  for (const { key, name, counts, request } of projects) {
    const project = searches.get(key)?.project;
    if (job === null || project === undefined) throw new Error('the job is gone');
    const { data, error, response } = await api.GET('/api/fills/{id}/projects/{project}', {
      params: {
        path: { id: job.id, project },
        query: { name, counts: counts.join(','), as: request.as },
      },
      parseAs: 'arrayBuffer',
    });
    if (!response.ok) throw new Refused(errorMessage(error) ?? `${response.status}`);
    files.push({ name: request.file, bytes: new Uint8Array(data as unknown as ArrayBuffer) });
  }
  return { files, archive: files.length > 1 ? await engine.archive(files) : null };
}

/** The name of a part in the projects. It counts once the person leaves the field; empty, the part gets its own back. */
function NameField({
  label,
  labelHidden = false,
  name,
  own,
  inCatalog,
  isDisabled = false,
  onName,
}: {
  label: string;
  labelHidden?: boolean;
  name: string;
  /** The name it has without another. */
  own: string;
  /** The catalog has the part under that name, so a button offers to take it from there. */
  inCatalog: boolean;
  isDisabled?: boolean;
  onName: (name: string) => void;
}) {
  const { t } = useLingui();
  const [draft, setDraft] = useState<string | null>(null);
  const field = useRef<HTMLDivElement>(null);
  return (
    <div ref={field}>
      <TextField
        label={label}
        labelHidden={labelHidden}
        value={draft ?? name}
        placeholder={own}
        maxLength={PART_NAME_MAX}
        isDisabled={isDisabled}
        onChange={setDraft}
        onBlur={() => {
          if (draft !== null) onName(draft);
          setDraft(null);
        }}
        onKeyDown={({ key, target }) => {
          if (key === 'Enter') (target as HTMLElement).blur();
        }}
        {...(name === own ? {} : { description: t`Was “${own}”` })}
      />
      {inCatalog && name !== own && !isDisabled && (
        <Button
          variant="quiet"
          className="-ml-4"
          aria-label={t`Take the name from the catalog: “${own}”`}
          onPress={({ pointerType }) => {
            onName(own);
            // The button goes away; a finger would only open the keyboard of the phone.
            if (pointerType === 'keyboard' || pointerType === 'virtual') {
              field.current?.querySelector('input')?.focus();
            }
          }}
        >
          <Trans>Take the name from the catalog</Trans>
        </Button>
      )}
    </div>
  );
}

function PartsSection({
  names,
  defaults,
  inCatalog,
  onName,
  how,
  onHow,
  laidOut,
  onLaidOut,
  unknown,
}: {
  names: readonly string[];
  /** The names without those a person gave. */
  defaults: readonly string[];
  /** Which of those are names of parts in the catalog. */
  inCatalog: readonly boolean[];
  onName: (part: number, name: string) => void;
  how: How;
  onHow: (how: How) => void;
  laidOut: readonly LaidOut[];
  onLaidOut: (laidOut: LaidOut[]) => void;
  /** The part the person came for, when the farm cannot tell which of these it is. */
  unknown: string | null;
}) {
  const { t } = useLingui();
  const isEmpty = laidOut.every(({ isTicked }) => !isTicked);
  const renamed = laidOut.flatMap(({ isTicked }, part) =>
    isTicked && inCatalog[part] && names[part] !== defaults[part] ? [part] : [],
  );
  return (
    <Section title={t`Parts on the bed`} divider={false}>
      {unknown !== null && (
        <Alert tone="info">
          <Trans>
            The farm does not know which of these parts is “{unknown}”. Untick the others to lay out
            only it.
          </Trans>
        </Alert>
      )}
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
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {laidOut.map((own, part) => {
          const label = names[part] as string;
          const before = defaults[part] as string;
          const change = (next: Partial<LaidOut>) =>
            onLaidOut(laidOut.map((other, at) => (at === part ? { ...other, ...next } : other)));
          return (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a version stay in their order
              key={part}
              className="flex flex-wrap items-start gap-x-4 gap-y-1"
            >
              <div className="flex min-w-0 max-w-96 flex-1 basis-60 items-start">
                <Checkbox
                  aria-label={label}
                  isSelected={own.isTicked}
                  onChange={(isTicked) => change({ isTicked })}
                />
                <div className="min-w-0 flex-1">
                  <NameField
                    label={t`Name of “${before}” in the project`}
                    labelHidden
                    name={label}
                    own={before}
                    inCatalog={inCatalog[part] === true}
                    isDisabled={!own.isTicked}
                    onName={(name) => onName(part, name)}
                  />
                </div>
              </div>
              {how === 'sets' && (
                <div className={`pl-11 desk:pl-0 ${own.isTicked ? '' : 'opacity-60'}`}>
                  <NumberField
                    label={label}
                    labelHidden
                    value={own.perSet}
                    onChange={(perSet) => change({ perSet })}
                    isDisabled={!own.isTicked}
                    minValue={1}
                    maxValue={MOST}
                    incrementLabel={t`One more ${label}`}
                    decrementLabel={t`One less ${label}`}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {renamed.length > 1 && (
        <Button
          className="self-start"
          onPress={() => {
            for (const part of renamed) onName(part, defaults[part] as string);
          }}
        >
          <Trans>Take all names from the catalog</Trans>
        </Button>
      )}
      <p className="m-0 max-w-prose text-meta text-muted">
        {isEmpty ? (
          <Trans>No part is ticked, so there is nothing to lay out.</Trans>
        ) : how === 'each' ? (
          <Trans>Every ticked part gets projects of its own.</Trans>
        ) : (
          <Trans>This many of each ticked part make one set.</Trans>
        )}{' '}
        <Trans>The names are for the project; the parts on the farm keep theirs.</Trans>
      </p>
    </Section>
  );
}

/** A project ready to be written, with what the farm needs to give its beds plates. */
interface FilledProject {
  /** The search it comes from. */
  key: string;
  name: string;
  /** The name of the printer profile. */
  printer: string;
  printerProfileId: string;
  /** It has no settings. */
  isBare: boolean;
  /** The objects of one set, by their names in the source project. */
  objects: Array<{ name: string; count: number; renamedTo?: string }>;
  /** A person gave a part another name, which the farm only learns when it makes the plates. */
  isRenamed: boolean;
  counts: number[];
  request: ProjectRequest;
}

type PlateOfBed = { id: string; plateId: string; plateName: string; made: boolean };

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
): Promise<Array<{ project: FilledProject; plates: PlateOfBed[] }>> {
  const { data, error, response } = await api.POST('/api/plates/fill', {
    body: {
      versionId,
      projects: projects.map(({ name, printerProfileId, objects, counts }) => ({
        name,
        printerProfileId,
        objects,
        counts,
      })),
    },
  });
  if (data === undefined) {
    throw new NoPlates(errorMessage(error) ?? `POST /api/plates/fill ${response.status}`);
  }
  return projects.map((project, index) => {
    const given = data.projects[index];
    if (given === undefined) throw new NoPlates('POST /api/plates/fill');
    const beds = project.request.beds.map((bed, at) => ({
      ...bed,
      name: given.beds[at]?.name ?? bed.name,
    }));
    return {
      project: {
        ...project,
        name: given.name,
        request: { ...project.request, file: `${given.fileName}.3mf`, beds },
      },
      plates: given.beds,
    };
  });
}

/** The farm made no plates; the message says why. */
class NoPlates extends Error {}

/** A project for the plates of its beds, on its way to the farm. */
interface Unkept {
  beds: string[];
  file: File;
}

/** The server did not write a project; the message says why. */
class Refused extends Error {}

/** Makes the projects of the beds found so far and downloads them; asks before they are lost. */
function DownloadSection({
  versionId,
  projects,
  searching,
  isEmpty,
  write,
  keepsBeds,
  placedAs,
  onPlacedAs,
}: {
  versionId: string;
  projects: FilledProject[];
  searching: boolean;
  /** No part is chosen. */
  isEmpty: boolean;
  write: (projects: readonly FilledProject[]) => Promise<Written>;
  /** The beds stay on the server when the page closes. */
  keepsBeds: boolean;
  placedAs: PlacedAs;
  onPlacedAs: (as: PlacedAs) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const mayMake = me != null && can(me, 'catalog.manage') && can(me, 'files.confirm');
  const [wanted, setWanted] = useState<'plates' | 'files'>('plates');
  const plates = mayMake && wanted === 'plates';
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<'write' | { noPlates: string } | { refused: string } | null>(
    null,
  );
  const [made, setMade] = useState<Made[]>([]);
  const [taken, setTaken] = useState('');
  /** The projects the farm did not take, and why. */
  const [unkept, setUnkept] = useState<{ projects: Unkept[]; reason: string } | null>(null);
  const urls = useRef<string[]>([]);
  useEffect(
    () => () => {
      for (const url of urls.current) URL.revokeObjectURL(url);
    },
    [],
  );
  const requests = projects.map(({ request }) => request);
  const beds = requests
    .map((request) =>
      [request.file, ...(request.names ?? []), ...request.beds.map((bed) => bed.name)].join('/'),
    )
    .join('|');
  const unsaved = !keepsBeds && (beds === '' ? searching : beds !== taken);
  const blocker = useBlocker({
    // Another part or plate chosen on this page is a change like any other.
    shouldBlockFn: ({ current, next }) => unsaved && current.routeId !== next.routeId,
    // A closed page would break off a project on its way to the farm.
    enableBeforeUnload: () => unsaved || pending,
    withResolver: true,
  });

  /** Gives the farm the projects for the pages of their plates. */
  async function keep(projects: readonly Unkept[]) {
    const missed: Unkept[] = [];
    let reason = '';
    for (const project of projects) {
      const problem = await keepProject(api, project.beds, project.file);
      if (problem === null) continue;
      missed.push(project);
      reason ||= problem;
    }
    setUnkept(missed.length === 0 ? null : { projects: missed, reason });
    void queryClient.invalidateQueries({ queryKey: PLATES_KEY });
  }

  async function sendAgain() {
    if (unkept === null) return;
    setPending(true);
    await keep(unkept.projects);
    setPending(false);
  }

  async function download() {
    setPending(true);
    setFailed(null);
    setUnkept(null);
    try {
      const given = plates
        ? await givePlates(api, versionId, projects)
        : projects.map((project) => ({ project, plates: [] }));
      if (plates) void queryClient.invalidateQueries({ queryKey: PLATES_KEY });
      const { files, archive: zip } = await write(given.map(({ project }) => project));
      for (const url of urls.current) URL.revokeObjectURL(url);
      const next = files.map(({ name, bytes }, index) => ({
        name,
        url: linkOf(bytes, 'model/3mf'),
        beds: given[index]?.project.counts.length ?? 0,
        plates: given[index]?.plates ?? [],
      }));
      const whole = zip === null ? next[0]?.url : linkOf(zip, 'application/zip');
      urls.current = [...next.map(({ url }) => url), ...(zip === null ? [] : [whole as string])];
      const link = document.createElement('a');
      link.href = whole as string;
      link.download = zip === null ? (next[0]?.name as string) : archiveName(projects);
      link.click();
      setMade(next);
      setTaken(beds);
      await keep(
        files.flatMap(({ name, bytes }, index) => {
          const own = given[index]?.plates ?? [];
          return own.length === 0
            ? []
            : [{ beds: own.map(({ id }) => id), file: new File([bytes], name) }];
        }),
      );
    } catch (error) {
      if (error instanceof NoPlates) setFailed({ noPlates: error.message });
      else setFailed(error instanceof Refused ? { refused: error.message } : 'write');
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
      <div className="flex flex-col gap-2">
        <SegmentedControl
          layout="stacked"
          label={t`Parts in the project`}
          options={[
            { id: 'copies', label: t`Separate copies` },
            { id: 'instances', label: t`Instances` },
          ]}
          value={placedAs}
          onChange={onPlacedAs}
        />
        <p className="m-0 max-w-prose text-meta text-muted">
          {placedAs === 'copies' ? (
            <Trans>
              Every part is an object of its own, so one can be changed without the rest.
            </Trans>
          ) : (
            <Trans>
              The parts are instances of one object in OrcaSlicer, so a change to one is a change to
              all.
            </Trans>
          )}
          {placedAs === 'instances' && projects.some(({ isBare }) => isBare) && (
            <>
              {' '}
              <Trans>
                A project without settings gets separate copies: instances would leave their places
                when you choose the printer.
              </Trans>
            </>
          )}
        </p>
      </div>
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
          {isEmpty ? (
            <Trans>Tick at least one part.</Trans>
          ) : requests.length === 0 ? (
            <Trans>There is no bed to put into a project yet.</Trans>
          ) : searching ? (
            <Trans>A search is still running. The project gets the beds found so far.</Trans>
          ) : plates ? (
            <Trans>
              Open a project in OrcaSlicer, slice its beds and send them with the farm’s plugin.
              Keep the names of the file and its beds: the farm knows a bed by them. A new plate’s
              page has the project until its first file comes.
            </Trans>
          ) : (
            <>
              <Trans>
                Open a project in OrcaSlicer, slice its beds and send them to the farm as usual.
              </Trans>
              {projects.some(({ isRenamed }) => isRenamed) && (
                <>
                  {' '}
                  <Trans>
                    The farm may not recognise a renamed part in such a file. If it has the part
                    already, choose it yourself when you link the file.
                  </Trans>
                </>
              )}
            </>
          )}
        </p>
      </div>
      {failed === 'write' && (
        <Alert tone="error">
          <Trans>The browser could not make the projects. Try again with fewer printers.</Trans>
        </Alert>
      )}
      {failed !== null && failed !== 'write' && 'refused' in failed && (
        <Alert tone="error">{failed.refused}</Alert>
      )}
      {failed !== null && failed !== 'write' && 'noPlates' in failed && (
        <Alert tone="error">
          {failed.noPlates}{' '}
          <Trans>No plates were created. The projects can still be downloaded without them.</Trans>
        </Alert>
      )}
      {made.length > 0 && <MadeProjects made={made} />}
      {unkept !== null && (
        <Alert tone="warning">
          <div className="flex flex-col items-start gap-3">
            <p className="m-0">
              <Trans>
                The farm did not keep the project, so the pages of the plates cannot give it. You
                have it in your downloads.
              </Trans>
              {unkept.reason !== '' && ` ${unkept.reason}`}
            </p>
            <Button isPending={pending} onPress={() => void sendAgain()}>
              <Trans>Send again</Trans>
            </Button>
          </div>
        </Alert>
      )}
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

/** An archive is named after what its projects hold and the printers they are for. */
function archiveName(projects: readonly FilledProject[]): string {
  const several = (names: string[]) => joined([...new Set(names)]);
  const words = [
    several(projects.map(({ name }) => name)),
    several(projects.map(({ printer }) => printer)),
  ];
  return `${fillFileName(words)}.zip`;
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
