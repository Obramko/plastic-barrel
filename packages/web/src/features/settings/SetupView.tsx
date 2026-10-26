import { ChevronRight } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import type { Me } from '../../app/api.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { useNavItems } from '../../app/Shell.tsx';
import { useMe } from '../../app/session.ts';

export function SetupView() {
  const me = useMe().data;
  return me == null ? null : <SetupList me={me} />;
}

/** The setup pages in one list: the phone's way into what the sidebar groups under "Setup". */
function SetupList({ me }: { me: Me }) {
  const { t } = useLingui();
  const { setup } = useNavItems(me);
  return (
    <>
      <PageHeader title={t`Setup`} />
      {setup.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>There is nothing here you may set up.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex max-w-[40rem] list-none flex-col border-rule border-b p-0">
          {setup.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.to} className="border-rule border-t">
                <Link
                  to={item.to}
                  className="flex min-h-14 items-center gap-3 px-1 text-text no-underline hover:bg-surface-hover"
                >
                  <Icon size={20} aria-hidden="true" className="shrink-0 text-muted" />
                  <span className="grow font-medium">{item.label}</span>
                  <ChevronRight size={16} aria-hidden="true" className="text-muted" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
