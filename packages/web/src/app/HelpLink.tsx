import { Help, Launch } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { lazy, useState } from 'react';
import { LazyDialog } from '../ui/LazyDialog.tsx';
import { type Me, useApi } from './api.ts';
import { helpPageOf } from './pageHelp.ts';
import { questionUsesQuery } from './questions.ts';
import { can, useMe } from './session.ts';

const HelpDialog = lazy(() =>
  import('../features/help/HelpDialog.tsx').then((module) => ({ default: module.HelpDialog })),
);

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

const LOOKS = {
  side: 'flex min-h-11 items-center gap-2.5 rounded-control px-2.5 font-medium text-muted no-underline hover:text-text',
  row: 'flex min-h-13 items-center gap-3 px-1 text-label text-text no-underline hover:bg-surface-hover',
};

/**
 * The menu's way to help: a dialog that answers questions when the farm does (ask-the-farm spec) and
 * the person may ask, else the user documentation. That opens in a new tab: the docs are a site of
 * their own, and an app installed on a phone has no back button to return from them.
 */
export function HelpLink({ placement, me }: { placement: 'side' | 'row'; me: Me }) {
  const { t, i18n } = useLingui();
  const [open, setOpen] = useState(false);
  const { data: uses } = useQuery({
    ...questionUsesQuery(useApi()),
    enabled: can(me, 'questions.ask'),
  });
  const side = placement === 'side';
  const icon = <Help size={side ? 16 : 20} aria-hidden="true" className="shrink-0 text-muted" />;
  if (uses !== undefined && (uses.farm !== null || uses.docs !== null)) {
    return (
      <>
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className={`w-full cursor-pointer border-0 bg-transparent text-left focus-visible:outline-2 focus-visible:outline-brass-hi ${LOOKS[placement]}`}
        >
          {icon}
          <span className={side ? '' : 'font-medium'}>
            <Trans>Help</Trans>
          </span>
        </button>
        <LazyDialog isOpen={open} title={t`Help`} onClose={() => setOpen(false)}>
          <HelpDialog isOpen={open} onClose={() => setOpen(false)} />
        </LazyDialog>
      </>
    );
  }
  return (
    <a href={helpHref(i18n.locale)} target="_blank" rel="noopener" className={LOOKS[placement]}>
      {icon}
      <span className={`grow ${side ? '' : 'font-medium'}`}>
        <Trans>
          Help <span className="sr-only">(opens in a new tab)</span>
        </Trans>
      </span>
      <Launch size={side ? 12 : 16} aria-hidden="true" className="shrink-0 text-muted" />
    </a>
  );
}
