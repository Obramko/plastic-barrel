import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { useEffectName } from './effects.ts';
import { spoolmanFilamentsQuery } from './queries.ts';

/** Joins words as the language lists them, each once: "Black and Orange". */
export function useWordList(): (words: Iterable<string>) => string {
  const { i18n } = useLingui();
  return (words) =>
    new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(new Set(words));
}

/**
 * Spoolman filaments by name for a person who confirms their links: maker, name and effect. A person
 * confirms filaments by name, so nothing is offered while the names are `pending`.
 */
export function useFilamentNames(enabled: boolean): {
  pending: boolean;
  nameOf: (id: string) => string;
  namesOf: (ids: string[]) => string;
} {
  const { t } = useLingui();
  const effectName = useEffectName();
  const list = useWordList();
  const spoolman = useQuery({ ...spoolmanFilamentsQuery(useApi()), enabled });
  const filaments = spoolman.data?.filaments;
  const nameOf = (id: string) => {
    const filament = filaments?.find((entry) => entry.id === id);
    if (filament === undefined) return t`Filament ${id}`;
    const name = [filament.vendor, filament.name].filter(Boolean).join(' ');
    if (!filament.effect) return name;
    const effect = filament.effect.name ?? effectName(filament.effect).toLowerCase();
    return `${name} (${effect})`;
  };
  return {
    pending: enabled && spoolman.isPending,
    nameOf,
    namesOf: (ids) => list(ids.map(nameOf)),
  };
}

/** Says that the closest earlier profile prints with other filaments than the loaded one. */
export function OtherFilamentWarning({
  closest,
  suited,
  tool,
}: {
  /** The earlier profile's name. */
  closest: string;
  /** Its filaments by name. */
  suited: string;
  /** The tool that holds the other spool; null for the printer's only one. */
  tool: number | null;
}) {
  const { t } = useLingui();
  const head = `T${tool}`;
  return (
    <Alert tone="warning">
      {tool === null
        ? t`${closest}, the closest earlier profile, prints with ${suited}. The loaded spool is not one of them.`
        : t`${closest}, the closest earlier profile, prints with ${suited}. The spool on ${head} is not one of them.`}
    </Alert>
  );
}
