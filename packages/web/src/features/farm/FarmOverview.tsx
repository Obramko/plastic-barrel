import { Add } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { isForbidden, printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Select } from '../../ui/Select.tsx';
import { NextVisitPanel } from './NextVisitPanel.tsx';
import { NoPrinterAccess } from './NoPrinterAccess.tsx';
import { PrinterDialog, type PrinterDialogTarget } from './PrinterDialog.tsx';
import { PrintingList } from './PrintingList.tsx';
import { Shelf } from './Shelf.tsx';
import { WaitingPanel } from './WaitingPanel.tsx';

const ALL = '';

function Summary({ printers }: { printers: PrinterView[] }) {
  const { t } = useLingui();
  const total = printers.length;
  const online = printers.filter((printer) => printer.state !== 'offline').length;
  return (
    <span>
      {t({
        message: plural(total, {
          one: `# printer, ${online} online`,
          other: `# printers, ${online} online`,
        }),
      })}
    </span>
  );
}

/** The farm at a glance (spec 7.4): the next visit, who waits for you, and the shelf. */
export function FarmOverview() {
  const { t } = useLingui();
  const me = useMe().data;
  const canView = me != null && can(me, 'printers.view');
  const printers = useQuery({ ...printersQuery(useApi()), enabled: canView });
  const now = useNow();
  const [tag, setTag] = useState(ALL);
  const [dialog, setDialog] = useState<PrinterDialogTarget | null>(null);
  const canOperate = me != null && can(me, 'printers.operate');
  const canManage = me != null && can(me, 'printers.manage');

  const all = printers.data ?? [];
  const tags = [...new Set(all.flatMap((printer) => printer.tags))].sort();
  const activeTag = tags.includes(tag) ? tag : ALL;
  const shown = activeTag === ALL ? all : all.filter((printer) => printer.tags.includes(activeTag));
  if (!canView || isForbidden(printers.error)) {
    return (
      <>
        <PageHeader title={t`Farm`} />
        <NoPrinterAccess />
      </>
    );
  }

  const addButton = canManage && (
    <Button onPress={() => setDialog({ kind: 'add' })}>
      <Add size={16} aria-hidden="true" />
      <Trans>Add printer</Trans>
    </Button>
  );

  return (
    <>
      <PageHeader
        title={t`Farm`}
        summary={printers.data === undefined ? null : <Summary printers={all} />}
        actions={
          (tags.length > 0 || canManage) && (
            <div className="flex flex-wrap items-center gap-2">
              {tags.length > 0 && (
                <Select
                  label={t`Tag`}
                  value={activeTag}
                  onChange={setTag}
                  options={[
                    { id: ALL, label: t`All printers` },
                    ...tags.map((name) => ({ id: name, label: name })),
                  ]}
                />
              )}
              {all.length > 0 && addButton}
            </div>
          )
        }
      />

      {printers.data === undefined ? (
        <section className="panel p-6 text-muted">
          {printers.isError ? (
            <p role="alert" className="m-0">
              <Trans>Could not load the printers.</Trans>
            </p>
          ) : (
            <p role="status" className="m-0">
              <Trans>Loading the printers…</Trans>
            </p>
          )}
        </section>
      ) : all.length === 0 ? (
        <section className="panel flex flex-col items-start gap-3 p-6">
          <h2 className="m-0 font-semibold text-[16px]">
            <Trans>No printers yet</Trans>
          </h2>
          <p className="m-0 text-muted">
            {canManage ? (
              <Trans>Add a Klipper printer by its Moonraker URL to see it here.</Trans>
            ) : (
              <Trans>Printers appear here once an administrator adds them.</Trans>
            )}
          </p>
          {addButton}
        </section>
      ) : (
        <>
          <div className="grid items-start gap-3.5 min-[1101px]:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] desk:gap-4">
            <NextVisitPanel />
            <WaitingPanel printers={shown} canOperate={canOperate} />
          </div>
          <PrintingList printers={shown} now={now} />
          <Shelf
            printers={shown}
            now={now}
            {...(canManage
              ? {
                  onSetPosition: (printer: PrinterView) =>
                    setDialog({ kind: 'edit', printer, focus: 'position' }),
                }
              : {})}
          />
        </>
      )}

      <PrinterDialog target={dialog} onClose={() => setDialog(null)} />
    </>
  );
}
