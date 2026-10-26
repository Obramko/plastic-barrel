import { useLingui as useLinguiRuntime } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useId } from 'react';
import { ToggleButton, ToggleButtonGroup } from 'react-aria-components';
import { activateLocale, LOCALES, type Locale } from '../i18n/i18n.ts';

/** Each language names itself, so these labels are not translated. */
const AUTONYMS: Record<Locale, string> = { en: 'EN', uk: 'УК' };

export function LanguageSwitch() {
  const { i18n } = useLinguiRuntime();
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="px-1.5 font-medium text-cap text-muted">
        <Trans>Language</Trans>
      </span>
      <ToggleButtonGroup
        aria-labelledby={labelId}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={[i18n.locale]}
        onSelectionChange={(keys) => {
          const [locale] = [...keys];
          const next = LOCALES.find((candidate) => candidate === locale);
          if (next !== undefined) activateLocale(next, true);
        }}
        className="well inline-flex gap-0.5 self-start rounded-[9px] p-[3px]"
      >
        {LOCALES.map((locale) => (
          <ToggleButton
            key={locale}
            id={locale}
            lang={locale}
            className="inline-flex min-h-[38px] min-w-12 cursor-pointer items-center justify-center rounded-well px-3 font-medium text-muted outline-brass-hi data-[selected]:bg-nested data-[selected]:text-text data-[selected]:shadow-raised data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-1"
          >
            {AUTONYMS[locale]}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </div>
  );
}
