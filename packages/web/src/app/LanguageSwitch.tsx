import { useLingui as useLinguiRuntime } from '@lingui/react';
import { useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { LOCALES, type Locale, switchLocale } from '../i18n/i18n.ts';
import { SegmentedControl } from '../ui/SegmentedControl.tsx';

/** Each language names itself in full, so these labels are not translated ("UK" reads as Britain). */
export const AUTONYMS: Record<Locale, string> = { en: 'English', uk: 'Українська' };

/**
 * Picks the app language. Without `onChange` the choice stays in this browser, as on the sign-in
 * page; signed in, `onChange` saves it as the user's setting.
 */
export function LanguageSwitch({
  onChange = (locale) => void switchLocale(locale, true),
  value,
  description,
  labelAside,
}: {
  onChange?: (locale: Locale) => void;
  /** The language shown as chosen; the app's current language when left out. */
  value?: Locale;
  description?: string;
  /** Beside the label, such as the levels the setting can be set at. */
  labelAside?: ReactNode;
}) {
  const { t } = useLingui();
  const { i18n } = useLinguiRuntime();
  const current = value ?? LOCALES.find((locale) => locale === i18n.locale) ?? 'en';
  return (
    <SegmentedControl
      label={t`Language`}
      layout="stacked"
      {...(description === undefined ? {} : { description })}
      labelAside={labelAside}
      value={current}
      onChange={onChange}
      options={LOCALES.map((locale) => ({ id: locale, label: AUTONYMS[locale], lang: locale }))}
    />
  );
}
