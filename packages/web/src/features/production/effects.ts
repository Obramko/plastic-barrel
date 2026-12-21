import { useLingui } from '@lingui/react/macro';
import { effectName, ORDINARY } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { type FilamentEffect, filamentEffectsQuery } from './queries.ts';

/** Names an effect in the page's language; a built-in one until a person renames it. */
export function useEffectName(): (effect: Pick<FilamentEffect, 'builtin' | 'name'>) => string {
  const { i18n } = useLingui();
  return (effect) => effectName(effect, i18n.locale === 'uk' ? 'uk' : 'en');
}

/**
 * The effects a colour rule asks for, as its line says them after the colours: "matte, glow", or an
 * empty string for any effect. A name a person gave keeps its letters.
 */
export function useEffectsText(): (effects: readonly string[] | null) => string {
  const { t } = useLingui();
  const api = useApi();
  const known = useQuery(filamentEffectsQuery(api));
  const nameOf = useEffectName();
  return (effects) =>
    (effects ?? [])
      .map((id) => {
        if (id === ORDINARY) return t`ordinary`;
        const effect = known.data?.find((candidate) => candidate.id === id);
        if (effect === undefined) return '?';
        return effect.name ?? nameOf(effect).toLowerCase();
      })
      .join(', ');
}
