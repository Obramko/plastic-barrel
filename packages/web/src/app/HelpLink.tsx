import { Help, Launch } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';

/** The docs site in the app's language, where it has one: the server serves it at /docs/. */
export function helpHref(locale: string): string {
  return locale === 'uk' ? '/docs/uk/' : '/docs/';
}

/**
 * The menu's way to the user documentation. It opens in a new tab: the docs are a site of their own,
 * and an app installed on a phone has no back button to return from them.
 */
export function HelpLink({ placement }: { placement: 'side' | 'row' }) {
  const { i18n } = useLingui();
  const side = placement === 'side';
  return (
    <a
      href={helpHref(i18n.locale)}
      target="_blank"
      rel="noopener"
      className={
        side
          ? 'flex min-h-11 items-center gap-2.5 rounded-control px-2.5 font-medium text-muted no-underline hover:text-text'
          : 'flex min-h-13 items-center gap-3 px-1 text-label text-text no-underline hover:bg-surface-hover'
      }
    >
      <Help size={side ? 16 : 20} aria-hidden="true" className="shrink-0 text-muted" />
      <span className={`grow ${side ? '' : 'font-medium'}`}>
        <Trans>
          Help <span className="sr-only">(opens in a new tab)</span>
        </Trans>
      </span>
      <Launch size={side ? 12 : 16} aria-hidden="true" className="shrink-0 text-muted" />
    </a>
  );
}
