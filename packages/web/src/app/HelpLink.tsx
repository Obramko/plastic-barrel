import { Help, Launch } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useRouterState } from '@tanstack/react-router';
import { helpPageOf } from './pageHelp.ts';
import { useMe } from './session.ts';

/**
 * The docs site in the app's language, where it has one: the server serves it at /docs/. `page` is a
 * page of it, such as `daily-work/queues`; without one, its start.
 */
export function helpHref(locale: string, page = ''): string {
  return `${locale === 'uk' ? '/docs/uk/' : '/docs/'}${page}`;
}

/**
 * The "?" beside a page's title: the documentation page about it (`PAGE_HELP`), in a new tab.
 * Nothing on a page without one, and on a kiosk, whose screen has no way back from another tab.
 */
export function PageHelpLink() {
  const { t, i18n } = useLingui();
  const me = useMe().data;
  const page = useRouterState({
    select: ({ matches }) => {
      const match = matches.at(-1);
      return match === undefined ? null : helpPageOf(match.routeId, match.search);
    },
  });
  if (page === null || me?.kiosk != null) return null;
  return (
    <a
      href={helpHref(i18n.locale, page)}
      target="_blank"
      rel="noopener"
      title={t`Help on this page`}
      aria-label={t`Help on this page (opens in a new tab)`}
      className="relative inline-flex shrink-0 rounded-full text-muted before:absolute before:-inset-3 before:content-[''] hover:text-text"
    >
      <Help size={20} aria-hidden="true" />
    </a>
  );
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
