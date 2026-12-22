import { useLingui } from '@lingui/react/macro';
import { effectName, ORDINARY } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDeletedText } from './deleted.ts';
import {
  allFilamentEffectsQuery,
  FILAMENT_EFFECTS_KEY,
  type FilamentEffect,
  SPOOLMAN_FILAMENTS_KEY,
} from './queries.ts';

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
  const known = useQuery(allFilamentEffectsQuery(api));
  const nameOf = useEffectName();
  const deletedText = useDeletedText();
  return (effects) =>
    (effects ?? [])
      .map((id) => {
        if (id === ORDINARY) return t`ordinary`;
        const effect = known.data?.find((candidate) => candidate.id === id);
        if (effect === undefined) return '?';
        return deletedText(effect.name ?? nameOf(effect).toLowerCase(), effect.deleted);
      })
      .join(', ');
}

/**
 * Gives a filament an effect in place of any other, or calls it ordinary with null. Resolves to a
 * message when it was refused, or null when it is done.
 */
export function useMarkFilament(): (
  filamentId: string,
  effectId: string | null,
) => Promise<string | null> {
  const api = useApi();
  const queryClient = useQueryClient();
  return async (filamentId, effectId) => {
    const { data, error } = await api.PUT('/api/filaments/{filamentId}/effect', {
      params: { path: { filamentId } },
      body: { effectId },
    });
    if (data === undefined) return errorMessage(error);
    void queryClient.invalidateQueries({ queryKey: FILAMENT_EFFECTS_KEY });
    // A filament's effect shows in the Spoolman lists too.
    void queryClient.invalidateQueries({ queryKey: SPOOLMAN_FILAMENTS_KEY });
    return null;
  };
}
