import { Locked } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { usePermissionLabel } from './permissions.ts';

/** A page's title and the permission it needs, in place of a page the viewer may not see. */
export function PermissionRefusal({ title, permission }: { title: string; permission: string }) {
  const label = usePermissionLabel()(permission).label;
  return (
    <>
      <PageHeader title={title} />
      <section className="flex flex-col items-start gap-1">
        <p className="m-0 inline-flex items-center gap-2 font-semibold text-label">
          <Locked size={16} aria-hidden="true" className="shrink-0 text-muted" />
          <Trans>This page needs the “{label}” permission.</Trans>
        </p>
        <p className="m-0 text-muted">
          <Trans>An administrator can give you a role with it.</Trans>
        </p>
      </section>
    </>
  );
}

/**
 * Shows a production page only to someone who may see it (spec 6.2c); everyone else gets the page's
 * title and the permission it needs, and the page asks the server for nothing.
 */
export function RequireView({
  permission,
  title,
  children,
}: {
  permission: string;
  title: string;
  children: ReactNode;
}) {
  const me = useMe().data;
  if (me == null) return null;
  if (!can(me, permission)) return <PermissionRefusal title={title} permission={permission} />;
  return children;
}
