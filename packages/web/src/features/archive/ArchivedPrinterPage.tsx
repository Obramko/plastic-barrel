import { Archive, ArrowLeft, Renew, TrashCan } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { isBinaryConfigFile } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { ApiError, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { imageUrl } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { NoPrinterAccess } from '../farm/NoPrinterAccess.tsx';
import { ModelPicture } from '../models/ModelPicture.tsx';
import { useNotificationText } from '../notifications/kinds.tsx';
import { BedLevelHistory } from '../printer/BedLevelPanel.tsx';
import type { BedRange } from '../printer/bedChart.ts';
import { backupsQuery, ConfigHistory } from '../printer/ConfigHistory.tsx';
import { LogEntries, logQuery } from '../printer/HealthPanel.tsx';
import { BACK_LINK } from './ArchiveList.tsx';
import { DeleteArchivedDialog } from './DeleteArchivedDialog.tsx';
import {
  type ArchivedPrinterDetail,
  archivedPrinterQuery,
  fullLogQuery,
  printerNotificationsQuery,
} from './queries.ts';
import { RestoreDialog } from './RestoreDialog.tsx';
import { useArchiveText } from './useArchiveText.ts';

const ROW =
  'flex flex-col gap-0.5 border-rule border-b py-2.5 last:border-b-0 desk:flex-row desk:gap-4';
const ROW_DATE = 'mono text-muted desk:w-44 desk:shrink-0';

function useWhen(): (iso: string) => string {
  const dates = useDates();
  return (iso) =>
    dates.format(new Date(iso), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
}

/** The most recent log entries; the button brings in the rest. */
function ArchivedLog({ printer }: { printer: ArchivedPrinterDetail }) {
  const { t } = useLingui();
  const api = useApi();
  const [all, setAll] = useState(false);
  const recent = useQuery(logQuery(api, printer.id));
  const full = useQuery({ ...fullLogQuery(api, printer.id), enabled: all });
  const entries = full.data ?? recent.data;
  const total = printer.counts.log;
  const more = !all && recent.data !== undefined && recent.data.length < total;
  return (
    <Section
      title={t`Log`}
      divider={false}
      aside={
        more ? (
          <Button variant="quiet" onPress={() => setAll(true)}>
            {t({
              message: plural(total, {
                one: 'All # entry',
                other: 'All # entries',
              }),
            })}
          </Button>
        ) : undefined
      }
    >
      {entries === undefined ? (
        <p role={recent.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {recent.isError ? (
            <Trans>Could not load the log.</Trans>
          ) : (
            <Trans>Loading the log…</Trans>
          )}
        </p>
      ) : entries.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>Nothing was logged.</Trans>
        </p>
      ) : (
        <LogEntries entries={entries} printer={null} />
      )}
      {all && full.isFetching && full.data === undefined && (
        <p role="status" className="m-0 text-muted">
          <Trans>Loading all entries…</Trans>
        </p>
      )}
      {full.isError && (
        <p role="alert" className="m-0 text-muted">
          <Trans>Could not load all entries.</Trans>
        </p>
      )}
    </Section>
  );
}

/** The notifications about the printer, as the notification centre worded them. */
function ArchivedNotifications({ printer }: { printer: ArchivedPrinterDetail }) {
  const { t } = useLingui();
  const when = useWhen();
  const say = useNotificationText();
  const list = useQuery(printerNotificationsQuery(useApi(), printer.id));
  const name = printer.name;
  return (
    <Section title={t`Notifications`}>
      {list.data === undefined ? (
        <p role={list.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {list.isError ? (
            <Trans>Could not load the notifications.</Trans>
          ) : (
            <Trans>Loading the notifications…</Trans>
          )}
        </p>
      ) : list.data.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No notifications about {name}.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {list.data.map((item) => (
            <li key={item.id} className={ROW}>
              <time dateTime={item.createdAt} className={ROW_DATE}>
                {when(item.createdAt)}
              </time>
              <span>{say(item)}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** The bed measurements the printer took, up to the day it was archived. */
function ArchivedBedLevel({ printer }: { printer: ArchivedPrinterDetail }) {
  const { t } = useLingui();
  const [range, setRange] = useState<BedRange>('365');
  const measured = printer.counts.bedMeasurements > 0;
  return (
    <Section
      title={t`Bed level`}
      divider={false}
      aside={
        measured ? (
          <SegmentedControl
            label={t`Period`}
            options={[
              { id: '30', label: t`30 days` },
              { id: '365', label: t`1 year` },
            ]}
            value={range}
            onChange={setRange}
          />
        ) : undefined
      }
    >
      {measured ? (
        <BedLevelHistory
          printerId={printer.id}
          range={range}
          until={new Date(printer.archivedAt)}
          empty={
            range === '30' ? (
              <Trans>No measurements in the last 30 days before it was archived.</Trans>
            ) : (
              <Trans>No measurements in the last year before it was archived.</Trans>
            )
          }
        />
      ) : (
        <p className="m-0 text-muted">
          <Trans>No bed measurements were taken.</Trans>
        </p>
      )}
    </Section>
  );
}

/**
 * The backed-up files with how many versions each has. Opening one shows what changed between its
 * versions; that is the content of the files, so it needs `printers.manage`.
 */
function ArchivedBackups({
  printer,
  canManage,
}: {
  printer: ArchivedPrinterDetail;
  canManage: boolean;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const [history, setHistory] = useState<string | null>(null);
  const backups = useQuery({
    ...backupsQuery(useApi(), printer.id),
    enabled: printer.counts.configVersions > 0,
  });
  const historyOf = (path: string) => t`History of ${path}`;
  return (
    <Section title={t`Configuration backups`}>
      {printer.counts.configVersions === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No configuration files were backed up.</Trans>
        </p>
      ) : backups.data === undefined ? (
        <p role={backups.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {backups.isError ? (
            <Trans>Could not load the backups.</Trans>
          ) : (
            <Trans>Loading the backups…</Trans>
          )}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {backups.data.files.map((file) => {
            const count = file.versions.length;
            const newest = file.versions[0];
            return (
              <li
                key={file.path}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 border-rule border-b py-2.5 last:border-b-0"
              >
                <span className={ROW_DATE}>
                  {newest === undefined
                    ? ''
                    : dates.format(new Date(newest.takenAt), {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                </span>
                <span className="flex min-w-0 grow flex-wrap items-baseline gap-x-3">
                  <span className="mono break-all">{file.path}</span>
                  <span className="text-muted">
                    {t({ message: plural(count, { one: '# version', other: '# versions' }) })}
                  </span>
                </span>
                {canManage && !isBinaryConfigFile(file.path) && (
                  <Button
                    variant="plain"
                    aria-label={historyOf(file.path)}
                    onPress={() => setHistory(file.path)}
                  >
                    <Trans>History</Trans>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {history !== null && (
        <Modal
          title={historyOf(history)}
          isOpen
          wide
          onOpenChange={(isOpen) => !isOpen && setHistory(null)}
        >
          <ConfigHistory printerId={printer.id} path={history} />
        </Modal>
      )}
    </Section>
  );
}

/**
 * An archived printer (`printers.view`): when it left and from where, and what the archive still
 * holds of it, to read. No camera, no temperatures, no controls: the printer is not running. Whoever
 * may restore or delete it finds the buttons here.
 */
export function ArchivedPrinterPage({ printerId }: { printerId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const text = useArchiveText();
  const canView = me != null && can(me, 'printers.view');
  const canArchive = me != null && can(me, 'printers.archive');
  const canDelete = me != null && can(me, 'printers.delete');
  const canManage = me != null && can(me, 'printers.manage');
  const canSeeEvents = me != null && can(me, 'notifications.view');
  const query = useQuery({ ...archivedPrinterQuery(api, printerId), enabled: canView });
  const [dialog, setDialog] = useState<'restore' | 'delete' | null>(null);
  const printer = query.data;

  const back = (
    <Link to="/archive" className={BACK_LINK}>
      <ArrowLeft size={16} aria-hidden="true" />
      <Trans>Archive</Trans>
    </Link>
  );

  if (!canView) {
    return (
      <>
        {back}
        <PageHeader title={t`Archived printer`} />
        <NoPrinterAccess />
      </>
    );
  }

  if (printer === undefined) {
    const gone = query.error instanceof ApiError && query.error.status === 404;
    return (
      <>
        {back}
        <PageHeader title={t`Archived printer`} />
        <p role={query.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {gone ? (
            <Trans>This printer is not in the archive.</Trans>
          ) : query.isError ? (
            <Trans>Could not load the printer.</Trans>
          ) : (
            <Trans>Loading the printer…</Trans>
          )}
        </p>
      </>
    );
  }

  const name = printer.name;
  const archivedOn = text.day(printer.archivedAt);
  return (
    <>
      {back}
      <div className="flex flex-wrap items-end gap-4">
        <ModelPicture
          src={printer.imageId === null ? null : imageUrl(printer.imageId)}
          className="size-20 desk:size-24"
        />
        <div className="min-w-0 grow">
          <PageHeader
            title={name}
            summary={
              <>
                <span className="inline-flex items-center gap-1.5 text-text">
                  <Archive size={16} aria-hidden="true" />
                  <Trans>Archived {archivedOn}</Trans>
                </span>
                {printer.modelName !== null && <span>{printer.modelName}</span>}
                <span>{text.wasIn(printer.archivedFrom)}</span>
              </>
            }
            actions={
              canArchive ? (
                <Button
                  variant="plain"
                  onPress={() => setDialog('restore')}
                  className="w-full desk:w-auto"
                >
                  <Renew size={16} aria-hidden="true" />
                  <Trans>Restore to the farm</Trans>
                </Button>
              ) : undefined
            }
          />
        </div>
      </div>
      <div className="grid items-start gap-6 desk:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-6">
          <ArchivedLog printer={printer} />
          {canSeeEvents && <ArchivedNotifications printer={printer} />}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <ArchivedBedLevel printer={printer} />
          <ArchivedBackups printer={printer} canManage={canManage} />
        </div>
      </div>
      {canDelete && (
        <Section title={t`Delete for good`}>
          <p className="m-0 max-w-prose text-muted">
            <Trans>Removes {name} and its history. This cannot be undone.</Trans>
          </p>
          <div>
            <Button
              variant="danger"
              onPress={() => setDialog('delete')}
              className="w-full desk:w-auto"
            >
              <TrashCan size={16} aria-hidden="true" />
              <Trans>Delete {name}…</Trans>
            </Button>
          </div>
        </Section>
      )}
      <RestoreDialog
        printer={printer}
        isOpen={dialog === 'restore'}
        onClose={() => setDialog(null)}
      />
      <DeleteArchivedDialog
        printer={printer}
        isOpen={dialog === 'delete'}
        onClose={() => setDialog(null)}
      />
    </>
  );
}
