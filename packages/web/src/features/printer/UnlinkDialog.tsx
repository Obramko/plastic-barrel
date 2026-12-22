import { Add, Close } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Select } from '../../ui/Select.tsx';
import { hexOf, Swatch } from '../production/bits.tsx';
import {
  type FilamentProfile,
  filamentProfilesQuery,
  type NamedColour,
  namedColoursQuery,
} from '../production/queries.ts';
import { coloursOf, firstList, profilesFor, type UntrackedEntry } from './untracked.ts';

export type UnlinkCard = 'empty' | 'untracked';

export interface UnlinkDialogProps {
  /** The printer, or what `printerOnTool` makes of it for `tool`. */
  printer: PrinterView;
  /** The tool the spool comes off, on a printer that keeps a spool per tool. */
  tool?: number | null;
  isOpen: boolean;
  onClose: () => void;
  /** The card chosen when the dialog opens. */
  card?: UnlinkCard;
}

/**
 * Unlinking the spool from a printer, or saying what is on a printer with no spool chosen (untracked
 * filament design 5, 7): "Printer is empty" or "Spool not tracked" with the list of filament
 * profiles and colours that may be loaded.
 */
export function UnlinkDialog({
  printer,
  tool = null,
  isOpen,
  onClose,
  card = 'empty',
}: UnlinkDialogProps) {
  const { t } = useLingui();
  const title =
    printer.spool === null
      ? t`What is on ${printer.name}`
      : t`Unlink the spool from ${printer.name}`;
  return (
    <Modal title={title} isOpen={isOpen} onOpenChange={(open) => !open && onClose()} wide>
      {isOpen && <UnlinkForm printer={printer} tool={tool} card={card} onDone={onClose} />}
    </Modal>
  );
}

function UnlinkForm({
  printer,
  tool,
  card,
  onDone,
}: {
  printer: PrinterView;
  tool: number | null;
  card: UnlinkCard;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const profiles = useQuery(filamentProfilesQuery(api));
  const named = useQuery(namedColoursQuery(api));
  const loaded = profiles.data !== undefined && named.data !== undefined;
  const offered = profilesFor(printer, profiles.data ?? []);
  const [chosen, setChosen] = useState<UnlinkCard>(card);
  // The list starts once the profiles and colours are in, from the last list or the spool (7.6).
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);

  const list =
    entries ??
    (loaded
      ? firstList(printer, profiles.data, named.data).map((entry) => ({
          ...entry,
          material: materialOf(entry.filamentProfileId, offered),
          // A profile is on the list once, so it tells the first lines apart.
          key: entry.filamentProfileId,
        }))
      : []);
  const change = (next: typeof list) => setEntries(next);
  const incomplete = list.length === 0 || list.some((entry) => entry.filamentProfileId === '');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    setError(null);
    if (chosen === 'untracked' && incomplete) return;
    setPending(true);
    const on = tool === null ? {} : { tool };
    const body =
      chosen === 'empty'
        ? { kind: 'empty' as const, ...on }
        : {
            kind: 'untracked' as const,
            ...on,
            entries: list.map(({ filamentProfileId, namedColourIds }) => ({
              filamentProfileId,
              namedColourIds,
            })),
          };
    const answer = await api
      .PUT('/api/printers/{id}/loaded', { params: { path: { id: printer.id } }, body })
      .catch(() => null);
    setPending(false);
    if (answer?.data !== undefined) {
      const view = answer.data;
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (old) => mergePrinter(old, view));
      onDone();
      return;
    }
    const code = (answer?.error as { code?: unknown } | undefined)?.code;
    setError(
      code === 'spoolman_unreachable'
        ? t`Could not reach Spoolman through ${printer.name}. Try again in a moment.`
        : ((answer === null ? null : errorMessage(answer.error)) ??
            t`Could not reach the server. Try again in a moment.`),
    );
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <p className="m-0 max-w-prose text-muted">
        {printer.spool?.id != null ? (
          <Trans>
            Spool №{printer.spool.id} comes off {printer.name} and nothing counts its filament any
            more. Say what is loaded: the scheduler sends plates that fit it.
          </Trans>
        ) : (
          <Trans>Say what is loaded: the scheduler sends plates that fit it.</Trans>
        )}
      </p>
      <ChoiceCards
        label={t`What is on ${printer.name}`}
        labelHidden
        value={chosen}
        onChange={setChosen}
        options={[
          {
            id: 'empty',
            label: tool === null ? t`Printer is empty` : t`T${tool} is empty`,
            description:
              tool === null
                ? t`Nothing starts on it until a spool is chosen or filament is loaded.`
                : t`No plate that prints with it starts until you choose a spool or a list for it.`,
          },
          {
            id: 'untracked',
            label: t`Spool not tracked`,
            description: t`A leftover the farm does not count: plates that fit any profile below may start.`,
          },
        ]}
      />
      {chosen === 'untracked' &&
        (loaded ? (
          <ListEditor
            entries={list}
            offered={offered}
            named={named.data}
            onChange={change}
            showError={tried}
            emptyLabel={tool === null ? t`Printer is empty` : t`T${tool} is empty`}
          />
        ) : (
          <p role="status" className="m-0 text-muted">
            <Trans>Loading the filament profiles…</Trans>
          </p>
        ))}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          {printer.spool === null ? <Trans>Save</Trans> : <Trans>Unlink the spool</Trans>}
        </Button>
      </div>
    </form>
  );
}

/** A line of the list being edited, with the material chosen first and a key of its own. */
type Entry = UntrackedEntry & { material: string; key: string };

let lastKey = 0;
const newKey = () => `added-${++lastKey}`;

function materialOf(profileId: string, profiles: readonly FilamentProfile[]): string {
  return profiles.find((profile) => profile.id === profileId)?.material ?? '';
}

/**
 * The list of profiles with colour checkboxes under each (design 7.3, 7.5): the material first
 * when there are several, then the profiles of that material; a profile is offered once.
 */
function ListEditor({
  entries,
  offered,
  named,
  onChange,
  showError,
  emptyLabel,
}: {
  entries: Entry[];
  offered: FilamentProfile[];
  named: NamedColour[];
  onChange: (entries: Entry[]) => void;
  showError: boolean;
  /** The other card's name, for a printer the farm knows no profiles of. */
  emptyLabel: string;
}) {
  const { t } = useLingui();
  const materials = [...new Set(offered.map((profile) => profile.material))].sort();
  const several = materials.length > 1;
  const used = new Set(entries.map((entry) => entry.filamentProfileId));
  const free = offered.filter((profile) => !used.has(profile.id));
  const update = (index: number, next: Entry) =>
    onChange(entries.map((entry, at) => (at === index ? next : entry)));

  if (offered.length === 0) {
    return (
      <Alert tone="info">
        <Trans>
          The farm knows no filament profiles for this printer yet. Upload a sliced plate first, or
          choose “{emptyLabel}”.
        </Trans>
      </Alert>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col p-0">
        {entries.map((entry, index) => {
          const profile = offered.find((candidate) => candidate.id === entry.filamentProfileId);
          const choices = offered.filter(
            (candidate) =>
              (candidate.id === entry.filamentProfileId || !used.has(candidate.id)) &&
              (!several || candidate.material === entry.material),
          );
          const colours = coloursOf(profile, named);
          return (
            <li
              key={entry.key}
              className="flex flex-col gap-2 border-rule border-t py-3 first:border-t-0 first:pt-0"
            >
              <div className="flex flex-wrap items-end gap-2">
                {several && (
                  <Select
                    label={t`Material`}
                    layout="stacked"
                    labelSize="small"
                    placeholder={t`Choose a material`}
                    value={entry.material}
                    options={materials.map((material) => ({ id: material, label: material }))}
                    onChange={(material) =>
                      update(index, {
                        key: entry.key,
                        material,
                        filamentProfileId: '',
                        namedColourIds: [],
                      })
                    }
                  />
                )}
                {(!several || entry.material !== '') && (
                  <Select
                    label={t`Filament profile`}
                    layout="stacked"
                    labelSize="small"
                    className="min-w-0 flex-1"
                    placeholder={t`Choose a profile`}
                    value={entry.filamentProfileId}
                    options={choices.map((candidate) => ({
                      id: candidate.id,
                      label: candidate.name,
                    }))}
                    onChange={(id) =>
                      update(index, {
                        key: entry.key,
                        material: materialOf(id, offered),
                        filamentProfileId: id,
                        namedColourIds: [],
                      })
                    }
                  />
                )}
                <Button
                  variant="quiet"
                  aria-label={t`Remove ${profile?.name ?? t`this profile`}`}
                  onPress={() => onChange(entries.filter((_, at) => at !== index))}
                >
                  <Close size={16} aria-hidden="true" />
                </Button>
              </div>
              {profile !== undefined && (
                <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
                  <legend className="p-0 text-meta text-muted">
                    <Trans>No ticks: any colour.</Trans>
                  </legend>
                  {colours.length > 0 && (
                    <div className="flex flex-wrap gap-x-4">
                      {colours.map((colour) => (
                        <Checkbox
                          key={colour.id}
                          isSelected={entry.namedColourIds.includes(colour.id)}
                          onChange={(on) =>
                            update(index, {
                              ...entry,
                              namedColourIds: on
                                ? [...entry.namedColourIds, colour.id]
                                : entry.namedColourIds.filter((id) => id !== colour.id),
                            })
                          }
                        >
                          <span className="inline-flex items-center gap-2">
                            <Swatch hexes={[hexOf(colour.hex)].flatMap((hex) => hex ?? [])} />
                            {colour.name}
                          </span>
                        </Checkbox>
                      ))}
                    </div>
                  )}
                </fieldset>
              )}
            </li>
          );
        })}
      </ul>
      {free.length > 0 && (
        <Button
          className="self-start"
          onPress={() =>
            onChange([
              ...entries,
              {
                key: newKey(),
                material: several ? '' : (materials[0] ?? ''),
                filamentProfileId: '',
                namedColourIds: [],
              },
            ])
          }
        >
          <Add size={16} aria-hidden="true" />
          <Trans>Add a profile</Trans>
        </Button>
      )}
      {showError &&
        (entries.length === 0 || entries.some((entry) => entry.filamentProfileId === '')) && (
          <Alert tone="error">
            <Trans>Choose a filament profile for each line, or remove the empty ones.</Trans>
          </Alert>
        )}
    </div>
  );
}
