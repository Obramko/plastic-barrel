import { Add, Edit, Link as LinkIcon, Printer, TrashCan, WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { ORDINARY } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { profilesQuery } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { normalHex } from '../../ui/ColourChooser.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SectionList } from '../../ui/SectionList.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useQueueName } from '../queues/queueText.ts';
import { Chip, hexOf, LoadState, makerAndMaterial, ROW, SearchBox, Swatch, TH } from './bits.tsx';
import { SuggestButton } from './ColourSuggestionsDialog.tsx';
import { EffectsSection } from './EffectsSection.tsx';
import { useEffectName, useMarkFilament } from './effects.ts';
import { FarmColourChooser } from './FarmColourChooser.tsx';
import { FilamentDensity } from './FilamentDensity.tsx';
import { Card, FilamentChip } from './filamentCards.tsx';
import type { FilamentSection } from './filamentSections.ts';
import { filamentHexes, LinkFilamentsDialog } from './LinkFilamentsDialog.tsx';
import { useProfileNames } from './profileNames.ts';
import {
  FILAMENT_PROFILES_KEY,
  type FilamentProfile,
  filamentEffectsQuery,
  filamentProfilesQuery,
  LINK_SUGGESTIONS_KEY,
  linkSuggestionsQuery,
  NAMED_COLOURS_KEY,
  type NamedColour,
  namedColoursQuery,
  SPOOLMAN_FILAMENTS_KEY,
  type SpoolmanFilament,
  spoolmanFilamentsQuery,
  UNLINKED_PROFILES_KEY,
  unlinkedProfilesQuery,
} from './queries.ts';
import { SuggestedLinks } from './SuggestedLinks.tsx';
import { UnlinkedProfilesBadge } from './UnlinkedProfilesBadge.tsx';

const ALL = 'all';

export interface FilamentsViewProps {
  section: FilamentSection;
  onSectionChange: (section: FilamentSection) => void;
}

/**
 * The Filaments page (decision 18): named colours, effects, filament profiles and filament density as
 * a list of sections on the left. Creating colours, effects and profiles needs `catalog.manage`; linking filaments
 * needs `filaments.map`; writing a density to Spoolman needs `filaments.density`.
 */
export function FilamentsView({ section, onSectionChange }: FilamentsViewProps) {
  const { t } = useLingui();
  const me = useMe().data;
  const manage = me != null && can(me, 'catalog.manage');
  const map = me != null && can(me, 'filaments.map');
  const [adding, setAdding] = useState(false);
  const sections: { id: FilamentSection; label: string; badge?: ReactNode }[] = [
    { id: 'colours', label: t`Named colours` },
    { id: 'effects', label: t`Effects` },
    {
      id: 'profiles',
      label: t`Filament profiles`,
      ...(map ? { badge: <UnlinkedProfilesBadge placement="side" /> } : {}),
    },
    { id: 'density', label: t`Density` },
  ];

  return (
    <>
      <PageHeader
        title={t`Filaments`}
        actions={
          manage &&
          section !== 'density' && (
            <Button variant="brass" onPress={() => setAdding(true)}>
              <Add size={16} aria-hidden="true" />
              {section === 'colours' ? (
                <Trans>Add a colour</Trans>
              ) : section === 'effects' ? (
                <Trans>Add an effect</Trans>
              ) : (
                <Trans>Add a profile</Trans>
              )}
            </Button>
          )
        }
      />
      <SectionList
        label={t`Sections`}
        sections={sections}
        current={section}
        onChange={onSectionChange}
      >
        {map && section !== 'profiles' && (
          <UnlinkedProfilesNotice onOpen={() => onSectionChange('profiles')} />
        )}
        {section === 'density' ? (
          <FilamentDensity />
        ) : section === 'colours' ? (
          <NamedColours
            map={map}
            manage={manage}
            adding={adding}
            onAdded={() => setAdding(false)}
          />
        ) : section === 'effects' ? (
          <EffectsSection
            map={map}
            manage={manage}
            adding={adding}
            onAdded={() => setAdding(false)}
          />
        ) : (
          <FilamentProfiles
            map={map}
            manage={manage}
            adding={adding}
            onAdded={() => setAdding(false)}
          />
        )}
      </SectionList>
    </>
  );
}

function NamedColours({
  map,
  manage,
  adding,
  onAdded,
}: {
  map: boolean;
  manage: boolean;
  adding: boolean;
  onAdded: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const colours = useQuery(namedColoursQuery(api));
  const filaments = useQuery(spoolmanFilamentsQuery(api));
  const unnamed = useQuery(spoolmanFilamentsQuery(api, { colour: 'none' }));
  const [editing, setEditing] = useState<NamedColour | null>(null);
  const [linking, setLinking] = useState<NamedColour | null>(null);
  const linkingName = linking?.name ?? '';
  const [naming, setNaming] = useState<SpoolmanFilament | null>(null);
  const [error, setError] = useState<string | null>(null);
  const filamentOf = (id: string) => filaments.data?.filaments.find((entry) => entry.id === id);

  function replace(next: NamedColour) {
    queryClient.setQueryData<NamedColour[]>(NAMED_COLOURS_KEY, (list) =>
      list === undefined
        ? [next]
        : list.some((entry) => entry.id === next.id)
          ? list.map((entry) => (entry.id === next.id ? next : entry))
          : [...list, next],
    );
    // A filament's colour shows in the Spoolman lists too.
    void queryClient.invalidateQueries({ queryKey: SPOOLMAN_FILAMENTS_KEY });
  }

  async function link(colour: NamedColour, filamentId: string): Promise<string | null> {
    const { data, error: refused } = await api.PUT(
      '/api/named-colours/{id}/filaments/{filamentId}',
      {
        params: { path: { id: colour.id, filamentId } },
      },
    );
    if (data === undefined) return errorMessage(refused);
    replace(data);
    return null;
  }

  async function unlink(colour: NamedColour, filamentId: string) {
    const { data, error: refused } = await api.DELETE(
      '/api/named-colours/{id}/filaments/{filamentId}',
      { params: { path: { id: colour.id, filamentId } } },
    );
    if (data === undefined) setError(errorMessage(refused));
    else {
      setError(null);
      replace(data);
    }
  }

  return (
    <>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          A named colour is a word the whole farm uses: orders ask for “black”, and every filament
          linked to it counts. A filament belongs to one colour.
        </Trans>
      </p>
      {error !== null && <Alert tone="error">{error}</Alert>}
      {colours.data === undefined ? (
        <LoadState failed={colours.isError}>
          <Trans>Loading the colours…</Trans>
        </LoadState>
      ) : colours.data.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            No named colours yet. Add one, such as “black”, and link the filaments that are black.
          </Trans>
        </p>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {colours.data.map((colour) => {
            const linked = colour.filamentIds.map(filamentOf);
            const several = linked.some(
              (filament) => (filament?.multiColourHexes?.length ?? 0) > 1,
            );
            const hex = hexOf(colour.hex);
            const swatch = several
              ? (
                  linked.find((filament) => (filament?.multiColourHexes?.length ?? 0) > 1)
                    ?.multiColourHexes ?? []
                ).flatMap((value) => hexOf(value) ?? [])
              : hex === null
                ? []
                : [hex];
            const name = colour.name;
            return (
              <Card key={colour.id}>
                <div className="flex items-center gap-3">
                  <Swatch hexes={swatch} className="size-11" />
                  <div className="flex min-w-0 grow flex-col">
                    <h2 className="m-0 font-semibold text-label">{name}</h2>
                    <span className="mono text-meta text-muted">
                      {several ? t`several colours` : (hex ?? '—')}
                    </span>
                  </div>
                  {manage && (
                    <Button
                      variant="quiet"
                      size="icon"
                      aria-label={t`Change ${name}`}
                      onPress={() => setEditing(colour)}
                    >
                      <Edit size={16} aria-hidden="true" />
                    </Button>
                  )}
                </div>
                {colour.filamentIds.length === 0 && (
                  <p className="m-0 text-muted">
                    <Trans>No filaments yet: link one so spools of it count as this colour.</Trans>
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  {colour.filamentIds.map((id) => (
                    <FilamentChip
                      key={id}
                      filament={filamentOf(id)}
                      name={filamentOf(id)?.name ?? t`Filament ${id}`}
                      onUnlink={map ? () => void unlink(colour, id) : undefined}
                    />
                  ))}
                  {map && (
                    <Button variant="quiet" onPress={() => setLinking(colour)}>
                      <LinkIcon size={16} aria-hidden="true" />
                      <Trans>Link a filament</Trans>
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      <section
        aria-labelledby="unnamed-filaments"
        className="flex flex-col gap-3 border-rule border-t pt-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="unnamed-filaments" className="m-0 font-semibold text-heading">
            <Trans>Filaments without a colour name</Trans>
          </h2>
          {map && <SuggestButton mayCreate={manage} />}
        </div>
        <p className="m-0 max-w-prose text-muted">
          <Trans>Spoolman has them, but no colour word yet. Orders by name never pick them.</Trans>
        </p>
        {unnamed.data === undefined ? (
          <LoadState failed={unnamed.isError}>
            <Trans>Loading the filaments…</Trans>
          </LoadState>
        ) : unnamed.data.filaments.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>Every filament has a colour name.</Trans>
          </p>
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={TH}>
                  <Trans>Filament</Trans>
                </th>
                {map && (
                  <th className={TH}>
                    <span className="sr-only">
                      <Trans>Name it</Trans>
                    </span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {unnamed.data.filaments.map((filament) => {
                const name = filament.name;
                return (
                  <tr key={filament.id} className={ROW}>
                    <td className="px-3 py-2">
                      <span className="flex items-center gap-3">
                        <Swatch hexes={filamentHexes(filament)} className="size-7" />
                        <span className="flex flex-col">
                          <span className="font-medium">{name}</span>
                          <span className="text-meta text-muted">{makerAndMaterial(filament)}</span>
                        </span>
                      </span>
                    </td>
                    {map && (
                      <td className="px-3 py-2 text-right">
                        <Button
                          aria-label={t`Name it: ${name}`}
                          onPress={() => setNaming(filament)}
                        >
                          <Trans>Name it</Trans>
                        </Button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <ColourDialog
        colour={editing}
        isOpen={adding || editing !== null}
        onClose={() => {
          setEditing(null);
          onAdded();
        }}
        onSaved={replace}
        onDeleted={(id) => {
          // Old orders still show its name.
          queryClient.setQueryData<NamedColour[]>(NAMED_COLOURS_KEY, (list) =>
            list?.map((entry) =>
              entry.id === id ? { ...entry, filamentIds: [], deleted: true } : entry,
            ),
          );
          void queryClient.invalidateQueries({ queryKey: SPOOLMAN_FILAMENTS_KEY });
        }}
      />
      <LinkFilamentsDialog
        title={t`Link filaments to ${linkingName}`}
        isOpen={linking !== null}
        onClose={() => setLinking(null)}
        exclude={linking?.filamentIds ?? []}
        onLink={async (ids) => {
          if (linking === null) return null;
          for (const id of ids) {
            const problem = await link(linking, id);
            if (problem !== null) return problem;
          }
          return null;
        }}
      />
      <NameItDialog
        filament={naming}
        colours={colours.data ?? []}
        onClose={() => setNaming(null)}
        onLink={(colour, filamentId) => link(colour, filamentId)}
      />
    </>
  );
}

/** Adds a named colour or changes one: its name and the hex it is drawn with; deleting it too. */
function ColourDialog({
  colour,
  isOpen,
  onClose,
  onSaved,
  onDeleted,
}: {
  colour: NamedColour | null;
  isOpen: boolean;
  onClose: () => void;
  onSaved: (colour: NamedColour) => void;
  onDeleted: (id: string) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queueName = useQueueName();
  const [name, setName] = useState('');
  const [hex, setHex] = useState<string | null>(null);
  const [otherNames, setOtherNames] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (isOpen) {
      setName(colour?.name ?? '');
      setHex(normalHex(colour?.hex));
      setOtherNames(colour?.otherNames.join(', ') ?? '');
      setError(null);
    }
  }, [isOpen, colour]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim() === '') return;
    setPending(true);
    const words = otherNames
      .split(',')
      .map((word) => word.trim())
      .filter((word) => word !== '');
    const { data, error: refused } =
      colour === null
        ? await api.POST('/api/named-colours', {
            body: { name: name.trim(), hex, otherNames: words },
          })
        : await api.PATCH('/api/named-colours/{id}', {
            params: { path: { id: colour.id } },
            body: { name: name.trim(), hex, otherNames: words },
          });
    setPending(false);
    if (data === undefined) setError(errorMessage(refused));
    else {
      onSaved(data);
      onClose();
    }
  }

  async function remove() {
    if (colour === null) return;
    const { response, error: refused } = await api.DELETE('/api/named-colours/{id}', {
      params: { path: { id: colour.id } },
    });
    if (response.ok) {
      onDeleted(colour.id);
      onClose();
    } else if (refused !== undefined && 'usage' in refused) {
      const { order, queue } = refused.usage;
      const orderName = order?.name ?? '';
      const queueLabel = queue === null ? '' : queueName(queue);
      setError(
        order !== null
          ? t`The order “${orderName}” still asks for this colour.`
          : t`A row of the queue “${queueLabel}” still asks for this colour.`,
      );
    } else setError(errorMessage(refused));
  }

  return (
    <Modal
      title={colour === null ? t`Add a colour` : t`Change the colour`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <TextField label={t`Name`} value={name} onChange={setName} isRequired autoFocus />
        <FarmColourChooser
          label={t`Colour`}
          value={hex}
          onChange={setHex}
          description={t`How swatches draw this colour. Optional.`}
        />
        <TextField
          label={t`Other names`}
          value={otherNames}
          onChange={setOtherNames}
          description={t`Only words that mean exactly this colour, such as the same word in another language, separated by commas. Add neighbouring shades as colours of their own.`}
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {colour !== null ? (
            <Button variant="quietDanger" onPress={() => void remove()}>
              <TrashCan size={16} aria-hidden="true" />
              <Trans>Delete colour</Trans>
            </Button>
          ) : (
            <span />
          )}
          <div className="flex flex-wrap gap-2">
            <Button onPress={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              type="submit"
              variant="brass"
              isPending={pending}
              isDisabled={name.trim() === ''}
            >
              {colour === null ? <Trans>Add a colour</Trans> : <Trans>Save</Trans>}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

/** Gives a filament without a colour name one of the named colours, and an effect if one is chosen. */
function NameItDialog({
  filament,
  colours,
  onClose,
  onLink,
}: {
  filament: SpoolmanFilament | null;
  colours: NamedColour[];
  onClose: () => void;
  onLink: (colour: NamedColour, filamentId: string) => Promise<string | null>;
}) {
  const { t } = useLingui();
  const api = useApi();
  const effects = useQuery(filamentEffectsQuery(api));
  const effectName = useEffectName();
  const mark = useMarkFilament();
  const [chosen, setChosen] = useState('');
  const [effect, setEffect] = useState('');
  const [error, setError] = useState<string | null>(null);
  // What the farm knows of its effect already; empty while nobody marked it.
  const marked = filament?.effect?.id ?? (filament?.ordinary ? ORDINARY : '');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the choice starts again for each filament
  useEffect(() => {
    setChosen('');
    setEffect(marked);
    setError(null);
  }, [filament]);
  const name = filament?.name ?? '';
  return (
    <Modal
      title={t`Name the colour of ${name}`}
      isOpen={filament !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {colours.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>Add a named colour first.</Trans>
        </p>
      ) : (
        <Select
          label={t`Named colour`}
          layout="stacked"
          options={colours.map((colour) => ({ id: colour.id, label: colour.name }))}
          value={chosen}
          onChange={setChosen}
        />
      )}
      <Select
        label={t`Effect`}
        layout="stacked"
        options={[
          ...(marked === '' ? [{ id: '', label: t`Not marked` }] : []),
          { id: ORDINARY, label: t`Ordinary` },
          ...(effects.data ?? []).map((entry) => ({ id: entry.id, label: effectName(entry) })),
        ]}
        value={effect}
        onChange={setEffect}
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isDisabled={chosen === ''}
          onPress={async () => {
            const colour = colours.find((entry) => entry.id === chosen);
            if (colour === undefined || filament === null) return;
            const problem =
              (await onLink(colour, filament.id)) ??
              (effect === marked
                ? null
                : await mark(filament.id, effect === ORDINARY ? null : effect));
            if (problem === null) onClose();
            else setError(problem);
          }}
        >
          <Trans>Name it</Trans>
        </Button>
      </div>
    </Modal>
  );
}

/** Names the filament profiles that hold plates up, on the sections that do not list them. */
function UnlinkedProfilesNotice({ onOpen }: { onOpen: () => void }) {
  const { t } = useLingui();
  const profileNames = useProfileNames();
  const profiles = useQuery(unlinkedProfilesQuery(useApi())).data ?? [];
  if (profiles.length === 0) return null;
  const names = profileNames(profiles.map((profile) => profile.name));
  return (
    <Alert tone="warning">
      <div className="flex flex-col items-start gap-1">
        <p className="m-0 max-w-prose">
          {t({
            message: plural(profiles.length, {
              one: `The farm does not know which filaments suit the profile ${names}. Plates sliced with it wait for a person.`,
              other: `The farm does not know which filaments suit the profiles ${names}. Plates sliced with them wait for a person.`,
            }),
          })}
        </p>
        <Button variant="quiet" onPress={onOpen} className="-ml-4">
          <LinkIcon size={16} aria-hidden="true" />
          {t({ message: 'Link filaments', context: 'an action' })}
        </Button>
      </div>
    </Alert>
  );
}

function FilamentProfiles({
  map,
  manage,
  adding,
  onAdded,
}: {
  map: boolean;
  manage: boolean;
  adding: boolean;
  onAdded: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const profiles = useQuery(filamentProfilesQuery(api));
  const printerProfiles = useQuery(profilesQuery(api));
  const filaments = useQuery(spoolmanFilamentsQuery(api));
  const suggestions = useQuery({ ...linkSuggestionsQuery(api), enabled: map });
  const unlinkedInUse = useQuery(unlinkedProfilesQuery(api)).data;
  const waiting = new Map(unlinkedInUse?.map((profile) => [profile.id, profile.plates]));
  const [search, setSearch] = useState('');
  const [printerProfile, setPrinterProfile] = useState(ALL);
  const [material, setMaterial] = useState(ALL);
  const [linking, setLinking] = useState<FilamentProfile | null>(null);
  const linkingName = linking?.name ?? '';
  const [deleting, setDeleting] = useState<FilamentProfile | null>(null);
  const deletingName = deleting?.name ?? '';
  const [error, setError] = useState<string | null>(null);
  const filamentOf = (id: string) => filaments.data?.filaments.find((entry) => entry.id === id);
  const printerProfileName = (id: string) =>
    printerProfiles.data?.find((entry) => entry.id === id)?.name ?? t`A removed printer profile`;

  function replace(next: FilamentProfile) {
    queryClient.setQueryData<FilamentProfile[]>(FILAMENT_PROFILES_KEY, (list) =>
      list === undefined
        ? [next]
        : list.some((entry) => entry.id === next.id)
          ? list.map((entry) => (entry.id === next.id ? next : entry))
          : [...list, next],
    );
    void queryClient.invalidateQueries({ queryKey: LINK_SUGGESTIONS_KEY });
    void queryClient.invalidateQueries({ queryKey: UNLINKED_PROFILES_KEY });
  }

  /** Links filaments to a profile; null when done, else why not. */
  async function link(profile: FilamentProfile, filamentIds: string[]): Promise<string | null> {
    const { data, error: refused } = await api.POST('/api/filament-profiles/{id}/filaments', {
      params: { path: { id: profile.id } },
      body: { filamentIds },
    });
    if (data === undefined) return errorMessage(refused) ?? t`Could not link the filaments.`;
    replace(data);
    return null;
  }

  /** Deletes the profile; a refusal says how many plate versions use it and on which plates. */
  async function remove(profile: FilamentProfile): Promise<string | null> {
    const { response, error: refused } = await api.DELETE('/api/filament-profiles/{id}', {
      params: { path: { id: profile.id } },
    });
    if (response.ok) {
      queryClient.setQueryData<FilamentProfile[]>(FILAMENT_PROFILES_KEY, (list) =>
        list?.filter((entry) => entry.id !== profile.id),
      );
      setError(null);
      return null;
    }
    if (refused !== undefined && 'usage' in refused) {
      const { plateVersions, plates } = refused.usage;
      const names = plates.map((plate) => plate.name).join(', ');
      return t({
        message: plural(plateVersions, {
          one: `This profile is used by # plate version, on: ${names}. Remove it from the plate first.`,
          other: `This profile is used by # plate versions, on: ${names}. Remove it from the plates first.`,
        }),
      });
    }
    return errorMessage(refused) ?? t`Could not delete the profile.`;
  }

  const needle = search.trim().toLocaleLowerCase();
  const all = profiles.data ?? [];
  const materials = [...new Set(all.map((profile) => profile.material))].sort();
  const usedPrinterProfiles = [...new Set(all.map((profile) => profile.printerProfileId))];
  const listed = all
    .filter(
      (profile) =>
        (needle === '' || profile.name.toLocaleLowerCase().includes(needle)) &&
        (printerProfile === ALL || profile.printerProfileId === printerProfile) &&
        (material === ALL || profile.material === material),
    )
    // Those that hold plates up come first; the rest stay by name.
    .toSorted((a, b) => Number(waiting.has(b.id)) - Number(waiting.has(a.id)));

  return (
    <>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          A filament profile is a slicer preset as the sliced file names it, and it belongs to one
          printer profile: what is sliced for one printer does not suit another. The farm links each
          profile to the Spoolman filaments that may be loaded for it; the spool picker can extend
          the links.
        </Trans>
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox
          label={t`Search profiles`}
          value={search}
          onChange={setSearch}
          className="w-full max-w-80"
        />
        <Select
          label={t`Printer profile`}
          options={[
            { id: ALL, label: t`All` },
            ...usedPrinterProfiles.map((id) => ({ id, label: printerProfileName(id) })),
          ]}
          value={printerProfile}
          onChange={setPrinterProfile}
        />
        <Select
          label={t`Material`}
          options={[
            { id: ALL, label: t`All` },
            ...materials.map((value) => ({ id: value, label: value })),
          ]}
          value={material}
          onChange={setMaterial}
        />
      </div>
      {error !== null && <Alert tone="error">{error}</Alert>}
      {profiles.data === undefined ? (
        <LoadState failed={profiles.isError}>
          <Trans>Loading the filament profiles…</Trans>
        </LoadState>
      ) : listed.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          {all.length === 0 ? (
            <Trans>
              No filament profiles yet. A sliced file names its profile, and the farm adds it then;
              you can add one by hand too.
            </Trans>
          ) : (
            <Trans>No filament profile matches the filters.</Trans>
          )}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {listed.map((profile) => {
            const unlinked = profile.filamentIds.length === 0;
            const plates = unlinkedInUse === undefined ? null : (waiting.get(profile.id) ?? 0);
            const suggestion = unlinked
              ? suggestions.data?.find((entry) => entry.filamentProfileId === profile.id)
              : undefined;
            const linkButton = map && (
              <Button
                variant={unlinked && suggestion === undefined ? 'plain' : 'quiet'}
                onPress={() => setLinking(profile)}
              >
                <LinkIcon size={16} aria-hidden="true" />
                {t({ message: 'Link filaments', context: 'an action' })}
              </Button>
            );
            return (
              <Card key={profile.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="m-0 mr-1 font-semibold text-label">{profile.name}</h2>
                  <Chip>{profile.material}</Chip>
                  <Chip tone="brass">
                    <Printer size={14} aria-hidden="true" />
                    {printerProfileName(profile.printerProfileId)}
                  </Chip>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    {unlinked && (
                      <span className="inline-flex min-h-6 items-center gap-1.5 rounded-full border border-check/40 px-2.5 text-check text-meta">
                        <WarningAlt size={14} aria-hidden="true" />
                        <Trans>No links yet</Trans>
                      </span>
                    )}
                    {manage && (
                      <Button
                        variant="quietDanger"
                        aria-label={t`Delete ${profile.name}`}
                        onPress={() => setDeleting(profile)}
                      >
                        <TrashCan size={16} aria-hidden="true" />
                        <Trans>Delete</Trans>
                      </Button>
                    )}
                  </div>
                </div>
                {unlinked && plates !== null && (
                  <p className="m-0 text-muted">
                    {plates === 0
                      ? t`The farm does not know which filaments suit this profile. No plate prints with it now.`
                      : t({
                          message: plural(plates, {
                            one: 'The farm does not know which filaments suit this profile. # plate uses it and waits for a person before each start. Link filaments, and the farm starts it by itself.',
                            other:
                              'The farm does not know which filaments suit this profile. # plates use it and wait for a person before each start. Link filaments, and the farm starts them by itself.',
                          }),
                        })}
                  </p>
                )}
                {map && suggestion !== undefined && (
                  <SuggestedLinks
                    suggestion={suggestion}
                    filamentOf={filamentOf}
                    onLink={async (filamentIds) => setError(await link(profile, filamentIds))}
                  >
                    {linkButton}
                  </SuggestedLinks>
                )}
                <div className="flex flex-wrap items-center gap-2 empty:hidden">
                  {profile.filamentIds.map((id) => (
                    <FilamentChip
                      key={id}
                      filament={filamentOf(id)}
                      name={filamentOf(id)?.name ?? t`Filament ${id}`}
                      onUnlink={
                        map
                          ? async () => {
                              const { data, error: refused } = await api.DELETE(
                                '/api/filament-profiles/{id}/filaments/{filamentId}',
                                { params: { path: { id: profile.id, filamentId: id } } },
                              );
                              if (data === undefined) setError(errorMessage(refused));
                              else {
                                setError(null);
                                replace(data);
                              }
                            }
                          : undefined
                      }
                    />
                  ))}
                  {suggestion === undefined && linkButton}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      <LinkFilamentsDialog
        title={t`Link filaments to ${linkingName}`}
        isOpen={linking !== null}
        onClose={() => setLinking(null)}
        context={
          linking !== null && (
            <>
              <Chip tone="brass">
                <Printer size={14} aria-hidden="true" />
                {printerProfileName(linking.printerProfileId)}
              </Chip>
              <Chip>{linking.material}</Chip>
            </>
          )
        }
        material={linking?.material ?? ''}
        {...(linking === null ? {} : { notLinkedTo: linking.id })}
        hint={t`The material starts as the profile’s own. Filaments already linked to this profile are not listed.`}
        onLink={(filamentIds) =>
          linking === null ? Promise.resolve(null) : link(linking, filamentIds)
        }
      />
      <ConfirmDialog
        title={t`Delete ${deletingName}?`}
        isOpen={deleting !== null}
        onClose={() => setDeleting(null)}
        confirmLabel={t`Delete profile`}
        confirmIcon={TrashCan}
        onConfirm={() => (deleting === null ? Promise.resolve(null) : remove(deleting))}
      >
        {deleting !== null && deleting.filamentIds.length > 0 ? (
          <Trans>
            The profile and its links to Spoolman filaments are removed. A profile that plates use
            cannot be deleted.
          </Trans>
        ) : (
          <Trans>The profile is removed. A profile that plates use cannot be deleted.</Trans>
        )}
      </ConfirmDialog>
      <AddProfileDialog
        isOpen={adding}
        onClose={onAdded}
        printerProfiles={(printerProfiles.data ?? []).map((entry) => ({
          id: entry.id,
          label: entry.name,
        }))}
        onAdded={replace}
      />
    </>
  );
}

/** Adds a filament profile by hand: its name, the printer profile it is for and its material. */
function AddProfileDialog({
  isOpen,
  onClose,
  printerProfiles,
  onAdded,
}: {
  isOpen: boolean;
  onClose: () => void;
  printerProfiles: { id: string; label: string }[];
  onAdded: (profile: FilamentProfile) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const [name, setName] = useState('');
  const [printerProfileId, setPrinterProfileId] = useState('');
  const [material, setMaterial] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (isOpen) {
      setName('');
      setPrinterProfileId(printerProfiles[0]?.id ?? '');
      setMaterial('');
      setError(null);
    }
  }, [isOpen, printerProfiles[0]?.id]);
  const ready = name.trim() !== '' && printerProfileId !== '' && material.trim() !== '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setPending(true);
    const { data, error: refused } = await api.POST('/api/filament-profiles', {
      body: { name: name.trim(), printerProfileId, material: material.trim() },
    });
    setPending(false);
    if (data === undefined) setError(errorMessage(refused));
    else {
      onAdded(data);
      onClose();
    }
  }

  return (
    <Modal
      title={t`Add a profile`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <TextField
          label={t`Name`}
          value={name}
          onChange={setName}
          isRequired
          autoFocus
          description={t`As the slicer names the preset.`}
        />
        {printerProfiles.length === 0 ? (
          <Alert tone="info">
            <Trans>Add a printer profile under Printer models first.</Trans>
          </Alert>
        ) : (
          <Select
            label={t`Printer profile`}
            layout="stacked"
            isRequired
            options={printerProfiles}
            value={printerProfileId}
            onChange={setPrinterProfileId}
          />
        )}
        <TextField
          label={t`Material`}
          value={material}
          onChange={setMaterial}
          isRequired
          placeholder="PLA"
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending} isDisabled={!ready}>
            <Trans>Add a profile</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
