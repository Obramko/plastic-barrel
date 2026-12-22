import { ChevronRight } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import type { Me } from './api.ts';
import { HelpLink } from './HelpLink.tsx';
import { hasProduction, type NavFold, type NavItem, onPhoneBar, useNavItems } from './navItems.tsx';
import { PageHeader } from './PageHeader.tsx';
import { useMe } from './session.ts';

export function MoreView() {
  const me = useMe().data;
  return me == null ? null : <MoreList me={me} />;
}

function Row({ item, nested = false }: { item: NavItem; nested?: boolean }) {
  const Icon = item.icon;
  return (
    <li>
      <Link
        to={item.to}
        className={`flex min-h-13 items-center gap-3 px-1 text-label text-text no-underline hover:bg-surface-hover ${nested ? 'pl-4' : ''}`}
      >
        <Icon size={20} aria-hidden="true" className="shrink-0 text-muted" />
        <span className="grow font-medium">{item.label}</span>
        {item.badge?.('side')}
        <ChevronRight size={16} aria-hidden="true" className="text-muted" />
      </Link>
      {item.sub !== undefined && (
        // The pages under it, under a rule as a fold's are.
        <ul aria-label={item.label} className="m-0 ml-3 list-none border-rule border-l p-0">
          {item.sub.map((sub) => (
            <Row key={sub.to} item={sub} nested />
          ))}
        </ul>
      )}
    </li>
  );
}

/** A folded group of the sidebar, open here: its name, then its pages under a rule. */
function Fold({ fold }: { fold: NavFold }) {
  const titleId = useId();
  const Icon = fold.icon;
  return (
    <li>
      <p id={titleId} className="m-0 flex min-h-13 items-center gap-3 px-1 text-label font-medium">
        <Icon size={20} aria-hidden="true" className="shrink-0 text-muted" />
        {fold.label}
      </p>
      <ul aria-labelledby={titleId} className="m-0 ml-3 list-none border-rule border-l p-0">
        {fold.items.map((item) => (
          <Row key={item.to} item={item} nested />
        ))}
      </ul>
    </li>
  );
}

/**
 * The phone's way into what the sidebar holds below the bottom bar: production with the catalog and
 * the scheduler, then the setup pages.
 */
function MoreList({ me }: { me: Me }) {
  const { t } = useLingui();
  const { main, production, setup } = useNavItems(me);
  const upkeep = main.filter((item) => !onPhoneBar(item));
  const productionId = useId();
  const setupId = useId();
  return (
    <>
      <PageHeader title={t`Menu`} />
      {upkeep.length > 0 && (
        <ul className="m-0 max-w-[40rem] list-none p-0">
          {upkeep.map((item) => (
            <Row key={item.to} item={item} />
          ))}
        </ul>
      )}
      {hasProduction(production) && (
        <nav aria-labelledby={productionId} className="flex max-w-[40rem] flex-col gap-1">
          <h2 id={productionId} className="m-0 px-1 font-medium text-meta text-muted">
            <Trans>Production</Trans>
          </h2>
          <ul className="m-0 list-none p-0">
            {production.items.map((item) => (
              <Row key={item.to} item={item} />
            ))}
            {production.catalog.items.length > 0 && <Fold fold={production.catalog} />}
            {production.scheduler.items.length > 0 && <Fold fold={production.scheduler} />}
          </ul>
        </nav>
      )}
      {setup.length > 0 && (
        <nav aria-labelledby={setupId} className="flex max-w-[40rem] flex-col gap-1">
          <h2 id={setupId} className="m-0 px-1 font-medium text-meta text-muted">
            <Trans>Setup</Trans>
          </h2>
          <ul className="m-0 list-none p-0">
            {setup.map((item) => (
              <Row key={item.to} item={item} />
            ))}
          </ul>
        </nav>
      )}
      <ul className="m-0 max-w-[40rem] list-none p-0">
        <li>
          <HelpLink placement="row" me={me} />
        </li>
      </ul>
    </>
  );
}
