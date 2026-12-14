import { ArrowLeft } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useApi } from '../../app/api.ts';
import { imageUrl } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { NoPrinterAccess } from '../farm/NoPrinterAccess.tsx';
import { ModelPicture } from '../models/ModelPicture.tsx';
import { archivePrintersQuery } from './queries.ts';
import { useArchiveText } from './useArchiveText.ts';

export const BACK_LINK =
  'inline-flex min-h-11 items-center gap-1.5 self-start text-muted no-underline hover:text-text';

/**
 * The printers off the farm, the latest archived first (`printers.view`). Each row opens the page of
 * that printer, where its history can be read, and where it can be restored or deleted.
 */
export function ArchiveList() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const text = useArchiveText();
  const canView = me != null && can(me, 'printers.view');
  const list = useQuery({ ...archivePrintersQuery(api), enabled: canView });

  // The archive opens from Edit farm; whoever may not change the farm goes back to the farm page.
  const canManage = me != null && can(me, 'printers.manage');
  const back = canManage ? (
    <Link to="/farm/edit" className={BACK_LINK}>
      <ArrowLeft size={16} aria-hidden="true" />
      <Trans>Edit farm</Trans>
    </Link>
  ) : (
    <Link to="/" className={BACK_LINK}>
      <ArrowLeft size={16} aria-hidden="true" />
      <Trans>Farm</Trans>
    </Link>
  );

  if (!canView) {
    return (
      <>
        {back}
        <PageHeader title={t`Archive`} />
        <NoPrinterAccess />
      </>
    );
  }

  const printers = list.data;
  const total = printers?.length ?? 0;
  return (
    <>
      {back}
      <PageHeader
        title={t`Archive`}
        summary={
          total === 0 ? null : (
            <span>
              {t({
                message: plural(total, {
                  one: '# printer off the farm. Its history is kept.',
                  other: '# printers off the farm. Their history is kept.',
                }),
              })}
            </span>
          )
        }
      />
      {printers === undefined ? (
        <p role={list.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {list.isError ? (
            <Trans>Could not load the archive.</Trans>
          ) : (
            <Trans>Loading the archive…</Trans>
          )}
        </p>
      ) : printers.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No printers are archived.</Trans>
        </p>
      ) : (
        <ul
          aria-label={t`Archived printers`}
          className="m-0 flex max-w-[64rem] list-none flex-col border-rule border-t p-0"
        >
          {printers.map((printer) => (
            <li key={printer.id} className="border-rule border-b last:border-b-0">
              <Link
                to="/archive/$printerId"
                params={{ printerId: printer.id }}
                className="flex min-h-16 items-center gap-3 py-3 text-text no-underline hover:bg-surface-hover"
              >
                <ModelPicture
                  src={printer.imageId === null ? null : imageUrl(printer.imageId)}
                  className="size-12"
                />
                <div className="flex min-w-0 grow flex-col gap-0.5 desk:flex-row desk:items-baseline desk:gap-4">
                  <span className="font-medium text-label desk:w-40 desk:shrink-0">
                    {printer.name}
                  </span>
                  <span className="text-muted desk:w-32 desk:shrink-0">{printer.modelName}</span>
                  <span className="text-muted">{text.wasIn(printer.archivedFrom)}</span>
                </div>
                <time
                  dateTime={printer.archivedAt}
                  className="mono shrink-0 text-meta text-muted desk:text-body"
                >
                  {text.day(printer.archivedAt)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
