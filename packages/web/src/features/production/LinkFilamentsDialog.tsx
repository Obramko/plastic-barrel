import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { colourWithEffect } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Select } from '../../ui/Select.tsx';
import { hexOf, makerAndMaterial, SearchBox, Swatch } from './bits.tsx';
import { useEffectName } from './effects.ts';
import { namedColoursQuery, type SpoolmanFilament, spoolmanFilamentsQuery } from './queries.ts';

const ALL = 'all';

export interface LinkFilamentsDialogProps {
  title: string;
  isOpen: boolean;
  onClose: () => void;
  /** Chips under the title, such as the profile's printer profile and material. */
  context?: ReactNode;
  /** The material the filter starts with; empty for all. */
  material?: string;
  /** Leaves out filaments already linked to this filament profile (server side). */
  notLinkedTo?: string;
  /** Leaves out these filaments, such as the ones a named colour already holds. */
  exclude?: readonly string[];
  /** A line under the filters that says what the list leaves out. */
  hint?: string;
  /** Links the ticked filaments; resolves to a message when it failed, or null when it is done. */
  onLink: (filamentIds: string[]) => Promise<string | null>;
}

/** What a filament's swatch shows: its colour, or each colour of a filament of several. */
export function filamentHexes(
  filament: Pick<SpoolmanFilament, 'colourHex' | 'multiColourHexes'>,
): string[] {
  const hexes = filament.multiColourHexes ?? [filament.colourHex];
  return hexes.flatMap((hex) => {
    const value = hexOf(hex);
    return value === null ? [] : [value];
  });
}

/**
 * Picks Spoolman filaments to link, several at once (decision 18): a search and Material, Maker and
 * Colour filters, then one action that links every ticked filament.
 */
export function LinkFilamentsDialog({
  title,
  isOpen,
  onClose,
  context,
  material: initialMaterial = '',
  notLinkedTo,
  exclude = [],
  hint,
  onLink,
}: LinkFilamentsDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const effectName = useEffectName();
  const [search, setSearch] = useState('');
  const [material, setMaterial] = useState(initialMaterial === '' ? ALL : initialMaterial);
  const [maker, setMaker] = useState(ALL);
  const [colour, setColour] = useState(ALL);
  const [ticked, setTicked] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (isOpen) {
      setSearch('');
      setMaterial(initialMaterial === '' ? ALL : initialMaterial);
      setMaker(ALL);
      setColour(ALL);
      setTicked([]);
      setError(null);
    }
  }, [isOpen, initialMaterial]);

  // Every filament, for the choices of the filters; the list itself is filtered by the server.
  const everything = useQuery({ ...spoolmanFilamentsQuery(api), enabled: isOpen });
  const named = useQuery({ ...namedColoursQuery(api), enabled: isOpen });
  const found = useQuery({
    ...spoolmanFilamentsQuery(api, {
      search,
      ...(material === ALL ? {} : { material }),
      ...(colour === ALL ? {} : { colour }),
      ...(notLinkedTo === undefined ? {} : { notLinkedTo }),
    }),
    enabled: isOpen,
  });
  const all = everything.data?.filaments ?? [];
  const materials = [...new Set([...all.map((filament) => filament.material), initialMaterial])]
    .filter((value) => value !== '')
    .sort();
  const makers = [...new Set(all.flatMap((filament) => filament.vendor ?? []))].sort();
  const listed = (found.data?.filaments ?? []).filter(
    (filament) => !exclude.includes(filament.id) && (maker === ALL || filament.vendor === maker),
  );
  const count = ticked.length;

  async function link() {
    setPending(true);
    setError(null);
    let problem: string | null;
    try {
      problem = await onLink(ticked);
    } catch {
      problem = t`Could not reach the server. Try again in a moment.`;
    }
    setPending(false);
    if (problem === null) onClose();
    else setError(problem);
  }

  const spoolman = found.data?.spoolman;
  return (
    <Modal
      title={title}
      wide
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {context !== undefined && <div className="flex flex-wrap gap-2">{context}</div>}
      <SearchBox label={t`Search Spoolman filaments`} value={search} onChange={setSearch} />
      <div className="flex flex-wrap gap-3">
        <Select
          label={t`Material`}
          options={[
            { id: ALL, label: t`All` },
            ...materials.map((value) => ({ id: value, label: value })),
          ]}
          value={material}
          onChange={setMaterial}
        />
        <Select
          label={t`Maker`}
          options={[
            { id: ALL, label: t`All` },
            ...makers.map((value) => ({ id: value, label: value })),
          ]}
          value={maker}
          onChange={setMaker}
        />
        <Select
          label={t`Colour`}
          options={[
            { id: ALL, label: t`All` },
            ...(named.data ?? []).map((entry) => ({ id: entry.id, label: entry.name })),
            { id: 'none', label: t`no colour name` },
          ]}
          value={colour}
          onChange={setColour}
        />
      </div>
      {hint !== undefined && <p className="m-0 text-meta text-muted">{hint}</p>}
      {spoolman === 'unconfigured' ? (
        <Alert tone="info">
          <Trans>The farm has no Spoolman. Add one under Farm settings, External services.</Trans>
        </Alert>
      ) : spoolman === 'unavailable' || spoolman === 'rejected' ? (
        <Alert tone="warning">
          <Trans>Spoolman cannot be reached, so the list may be out of date.</Trans>
        </Alert>
      ) : null}
      {found.data === undefined ? (
        <p role={found.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {found.isError ? (
            <Trans>Could not load the filaments.</Trans>
          ) : (
            <Trans>Loading the filaments…</Trans>
          )}
        </p>
      ) : listed.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No filament matches the filters.</Trans>
        </p>
      ) : (
        <ul
          aria-label={t`Filaments`}
          className="m-0 flex max-h-[45dvh] list-none flex-col overflow-y-auto border-rule border-y p-0"
        >
          {listed.map((filament) => (
            <li key={filament.id} className="border-rule [&:not(:first-child)]:border-t">
              <Checkbox
                isSelected={ticked.includes(filament.id)}
                onChange={(on) =>
                  setTicked((list) =>
                    on ? [...list, filament.id] : list.filter((id) => id !== filament.id),
                  )
                }
                className="w-full px-1"
              >
                <Swatch hexes={filamentHexes(filament)} className="size-7" />
                <span className="flex min-w-0 grow flex-col">
                  <span className="font-medium">{filament.name}</span>
                  <span className="text-meta text-muted">{makerAndMaterial(filament)}</span>
                  <span className="text-meta text-muted">
                    {colourWithEffect(
                      filament.namedColour?.name ?? t`no colour name`,
                      filament.effect ? effectName(filament.effect) : null,
                    )}
                  </span>
                </span>
              </Checkbox>
            </li>
          ))}
        </ul>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="font-medium" aria-live="polite">
          {count > 0 && t({ message: plural(count, { one: '# selected', other: '# selected' }) })}
        </span>
        <div className="flex flex-wrap gap-2">
          <Button onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            variant="brass"
            isPending={pending}
            isDisabled={count === 0}
            onPress={() => void link()}
          >
            {count === 0
              ? t`Link filaments`
              : t({
                  message: plural(count, { one: 'Link # filament', other: 'Link # filaments' }),
                })}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
