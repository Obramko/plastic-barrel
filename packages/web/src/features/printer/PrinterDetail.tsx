import { ChevronRight, Edit, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { LastKnown, STALE_LOOK, useIsStale } from '../../app/LastKnown.tsx';
import { PageHeader } from '../../app/PageHeader.tsx';
import {
  connectionKey,
  connectionQuery,
  isForbidden,
  PRINTERS_KEY,
  printersQuery,
  VISIT_KEY,
} from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NoPrinterAccess } from '../farm/NoPrinterAccess.tsx';
import { PrinterDialog, type PrinterDialogTarget } from '../farm/PrinterDialog.tsx';
import { Tag } from '../farm/PrinterTile.tsx';
import { formatPosition } from '../farm/position.ts';
import { useOfflineReason, useStateLook } from '../farm/states.tsx';
import { ModeSwitch } from './ModeSwitch.tsx';
import {
  CameraPanel,
  DetailsPanel,
  HeatersPanel,
  JobPanel,
  NeedsCheckPanel,
  RecentEvents,
} from './panels.tsx';

function DeleteDialog({
  printer,
  isOpen,
  onClose,
}: {
  printer: PrinterView;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = printer.name;

  async function remove() {
    setPending(true);
    setError(null);
    try {
      const { response, error: failure } = await api.DELETE('/api/printers/{id}', {
        params: { path: { id: printer.id } },
      });
      if (!response.ok) {
        setError(failure?.error ?? t`The server did not delete the printer.`);
        return;
      }
      queryClient.removeQueries({ queryKey: connectionKey(printer.id) });
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
        list?.filter((view) => view.id !== printer.id),
      );
      // Deleting a printer does not send a new visit on the event stream.
      void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
      await navigate({ to: '/' });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      title={t`Delete ${name}?`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <p className="m-0 text-muted">
        <Trans>
          The printer leaves the farm and its connection settings are removed. Notifications about
          it stay. This cannot be undone.
        </Trans>
      </p>
      {error !== null && (
        <p role="alert" className="m-0 rounded-nested bg-check-tint px-3 py-2.5 text-check">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button variant="danger" isPending={pending} onPress={() => void remove()}>
          <TrashCan size={16} aria-hidden="true" />
          <Trans>Delete printer</Trans>
        </Button>
      </div>
    </Modal>
  );
}

function StateLine({ printer }: { printer: PrinterView }) {
  const stale = useIsStale();
  const look = useStateLook()(printer.state);
  const offlineReason = useOfflineReason()(printer);
  const Icon = look.icon;
  const detail =
    printer.state === 'offline'
      ? offlineReason
      : printer.state === 'error'
        ? printer.snapshot.stateMessage
        : null;
  const position = printer.grid === null ? null : formatPosition(printer.grid);
  return (
    <span
      data-stale={stale}
      className={`inline-flex flex-wrap items-center gap-x-4 gap-y-1 ${stale ? STALE_LOOK : ''}`}
    >
      <span className={`inline-flex items-center gap-1.5 font-medium ${look.tone}`}>
        <Icon size={16} aria-hidden="true" />
        {look.label}
        {detail !== null && <span className="font-normal text-muted">({detail})</span>}
      </span>
      {position !== null && (
        <span>
          <Trans>
            Shelf <span className="mono text-text">{position}</span>
          </Trans>
        </span>
      )}
      {printer.tags.length > 0 && (
        <span className="inline-flex flex-wrap gap-1">
          {printer.tags.map((tag) => (
            <Tag key={tag}>{tag}</Tag>
          ))}
        </span>
      )}
    </span>
  );
}

/** One printer in full (spec 7.5): its state, the check it waits for, its mode, job and heaters. */
export function PrinterDetail({ printerId }: { printerId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const now = useNow();
  const canOperate = me != null && can(me, 'printers.operate');
  const canManage = me != null && can(me, 'printers.manage');
  const canSeeEvents = me != null && can(me, 'notifications.view');
  const canView = me != null && can(me, 'printers.view');
  const printers = useQuery({ ...printersQuery(api), enabled: canView });
  const connection = useQuery({ ...connectionQuery(api, printerId), enabled: canManage });
  const [dialog, setDialog] = useState<PrinterDialogTarget | null>(null);
  const [deleting, setDeleting] = useState(false);
  const printer = printers.data?.find((view) => view.id === printerId);

  const breadcrumb = (name: string) => (
    <nav aria-label={t`Breadcrumb`} className="flex items-center gap-1.5 text-cap text-muted">
      <Link to="/" className="text-brass-hi">
        <Trans>Farm</Trans>
      </Link>
      <ChevronRight size={14} aria-hidden="true" />
      <span aria-current="page">{name}</span>
    </nav>
  );

  if (!canView || isForbidden(printers.error)) {
    return (
      <>
        {breadcrumb(t`Printer`)}
        <PageHeader title={t`Printer`} />
        <NoPrinterAccess />
      </>
    );
  }

  if (printer === undefined) {
    return (
      <>
        {breadcrumb(t`Printer`)}
        <PageHeader title={t`Printer`} />
        <p role={printers.isError ? 'alert' : 'status'} className="panel m-0 p-6 text-muted">
          {printers.data !== undefined ? (
            <Trans>There is no such printer.</Trans>
          ) : printers.isError ? (
            <Trans>Could not load the printers.</Trans>
          ) : (
            <Trans>Loading the printer…</Trans>
          )}
        </p>
      </>
    );
  }

  const manageActions = canManage && (
    <div className="flex flex-wrap gap-2 border-line border-t pt-3">
      <Button
        isDisabled={connection.data === undefined && !connection.isError}
        onPress={() =>
          setDialog({
            kind: 'edit',
            printer,
            ...(connection.data === undefined ? {} : { connection: connection.data }),
          })
        }
      >
        <Edit size={16} aria-hidden="true" />
        <Trans>Edit</Trans>
      </Button>
      <Button variant="danger" onPress={() => setDeleting(true)}>
        <TrashCan size={16} aria-hidden="true" />
        <Trans>Delete</Trans>
      </Button>
    </div>
  );

  return (
    <>
      {breadcrumb(printer.name)}
      <PageHeader
        title={printer.name}
        summary={<StateLine printer={printer} />}
        actions={<ModeSwitch printer={printer} canOperate={canOperate} />}
      />
      <LastKnown innerClassName="flex flex-col gap-4">
        <NeedsCheckPanel printer={printer} canOperate={canOperate} />
        <div className="flex flex-wrap items-start gap-4">
          <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
            <CameraPanel />
            <JobPanel printer={printer} now={now} />
          </div>
          <div className="flex min-w-0 flex-[1_1_340px] flex-col gap-4">
            <HeatersPanel printer={printer} />
            <DetailsPanel
              printer={printer}
              {...(connection.data === undefined ? {} : { baseUrl: connection.data.baseUrl })}
              actions={manageActions}
            />
            {canSeeEvents && <RecentEvents printerId={printer.id} now={now} />}
          </div>
        </div>
      </LastKnown>
      <PrinterDialog target={dialog} onClose={() => setDialog(null)} />
      {canManage && (
        <DeleteDialog printer={printer} isOpen={deleting} onClose={() => setDeleting(false)} />
      )}
    </>
  );
}
