import { useLingui } from '@lingui/react/macro';

/**
 * Filament profiles by name inside a sentence, each once and in quotes, since a preset's name is
 * several words of its own: “Tabby PETG 20 December” and “Whiskers PLA”.
 */
export function useProfileNames(): (names: Iterable<string>) => string {
  const { t, i18n } = useLingui();
  return (names) =>
    new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
      [...new Set(names)].map((name) => t`“${name}”`),
    );
}
