import { CheckmarkFilled } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { printersQuery } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { useTimeText } from '../farm/time.ts';
import { usePlaceLine } from '../farm/usePlaceLine.ts';
import {
  byFolder,
  DISTRIBUTION_KEY,
  type PrintersWithFiles,
  type PrinterWithFiles,
  printersWithFilesQuery,
} from './distribution.ts';
import { useSize } from './VersionFiles.tsx';

interface Row {
  /** The printer that owns the folder; the file goes there once for the whole group. */
  id: string;
  label: string;
  /** Where a lone printer stands; null for a shared folder or a printer without a place. */
  place: PrinterView['place'];
  shared: boolean;
  what: string;
  when: string;
  timing: 'now' | 'later' | 'never';
  ticked: boolean;
  blocked: boolean;
}

const printingNow = (view: PrinterView | undefined) =>
  view?.snapshot.job.state === 'printing' || view?.snapshot.job.state === 'paused';
const online = (view: PrinterView | undefined) => view?.snapshot.connection === 'online';

/** Each folder without the version, with when the file would go there. */
function useRows(overview: PrintersWithFiles, sizeBytes: number, now: Date): Row[] {
  const { t } = useLingui();
  const size = useSize();
  const time = useTimeText();
  const views = useQuery(printersQuery(useApi())).data ?? [];
  const versionId = overview.newest?.versionId;
  const viewOf = (id: string) => views.find((view) => view.id === id);
  const holdsIt = (printer: PrinterWithFiles) =>
    printer.holds.some((held) => held.versionId === versionId);
  return byFolder(overview.printers)
    .filter((folder) => !folder.some(holdsIt))
    .map((folder) => {
      const group = folder.map((printer) => viewOf(printer.id));
      const first = folder[0] as PrinterWithFiles;
      const older = first.holds[0]?.number ?? null;
      const allOut = group.every((view) => view?.mode === 'out_of_service');
      const free = group.some((view) => online(view) && !printingNow(view));
      const anyOnline = group.some(online);
      const short = first.freeBytes !== null && first.freeBytes < sizeBytes;
      const writable = folder.some((printer) => printer.writable);
      const printing = group.find(printingNow);
      const blocked = short || !writable;
      const needed = size(sizeBytes);
      const freeSpace = first.freeBytes === null ? '' : size(first.freeBytes);
      const held = older === null ? t`No file of this plate` : t`Has version ${older}`;
      const end = printing?.endsAt == null ? null : time.clock(new Date(printing.endsAt), now);
      const row = {
        id: first.id,
        label: folder.map(({ name }) => name).join(', '),
        // Printers of one folder may stand apart; one place says where only for a lone printer.
        place: folder.length === 1 ? (viewOf(first.id)?.place ?? null) : null,
      };
      const shared = folder.length > 1;
      if (short) {
        return {
          ...row,
          shared,
          what: t`Only ${freeSpace} free`,
          when: t`The file needs ${needed}`,
          timing: 'never' as const,
          ticked: false,
          blocked,
        };
      }
      if (!writable) {
        return {
          ...row,
          shared,
          what: held,
          when: t`This server may not write to it`,
          timing: 'never' as const,
          ticked: false,
          blocked,
        };
      }
      if (allOut) {
        return {
          ...row,
          shared,
          what: t`Out of service`,
          when: t`Now, if ticked`,
          timing: 'now' as const,
          ticked: false,
          blocked,
        };
      }
      if (free) {
        return {
          ...row,
          shared,
          what: held,
          when: t`Now`,
          timing: 'now' as const,
          ticked: true,
          blocked,
        };
      }
      if (anyOnline) {
        return {
          ...row,
          shared,
          what:
            older === null ? t`Printing, no file of this plate` : t`Printing, has version ${older}`,
          when: end === null ? t`After its print` : t`After its print, about ${end}`,
          timing: 'later' as const,
          ticked: true,
          blocked,
        };
      }
      return {
        ...row,
        shared,
        what: t`Offline`,
        when: t`When it is back online`,
        timing: 'later' as const,
        ticked: true,
        blocked,
      };
    });
}

/** The dialog for a plate whose printers are still to be read, as after linking a file. */
export function DistributeChoice({
  plateId,
  plateName,
  onClose,
}: {
  plateId: string;
  plateName: string;
  onClose: () => void;
}) {
  const overview = useQuery(printersWithFilesQuery(useApi(), plateId)).data;
  const now = useNow();
  if (overview === undefined) return null;
  return (
    <DistributeDialog
      plateId={plateId}
      plateName={plateName}
      overview={overview}
      now={now}
      onClose={onClose}
    />
  );
}

/**
 * Choosing the printers for a version (frames `dist-dialog`, `dist-big-dialog`): the ones without it,
 * with when the file goes to each. Printers of one folder are one row, since the file goes there once.
 */
export function DistributeDialog({
  plateId,
  plateName,
  overview,
  now,
  onClose,
}: {
  plateId: string;
  plateName: string;
  overview: PrintersWithFiles;
  now: Date;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const size = useSize();
  const newest = overview.newest;
  const sizeBytes = newest?.sizeBytes ?? 0;
  const rows = useRows(overview, sizeBytes, now);
  const placeOf = usePlaceLine();
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const isOn = (row: Row) =>
    !row.blocked && (row.ticked ? !unticked.has(row.id) : ticked.has(row.id));
  const chosen = rows.filter(isOn);
  const nowCount = chosen.filter((row) => row.timing === 'now').length;
  const laterCount = chosen.length - nowCount;
  const holders = overview.printers.filter((printer) =>
    printer.holds.some((held) => held.versionId === newest?.versionId),
  );
  const names = holders.map(({ name }) => name).join(', ');
  const number = newest?.number ?? 0;
  const count = chosen.length;

  function toggle(row: Row, on: boolean) {
    const change = (set: ReadonlySet<string>, add: boolean) => {
      const next = new Set(set);
      if (add) next.add(row.id);
      else next.delete(row.id);
      return next;
    };
    if (row.ticked) setUnticked((set) => change(set, !on));
    else setTicked((set) => change(set, on));
  }

  async function send() {
    setPending(true);
    setProblem(null);
    const { error } = await api.POST('/api/plates/{id}/distribute', {
      params: { path: { id: plateId } },
      body: { printerIds: chosen.map(({ id }) => id) },
    });
    setPending(false);
    if (error !== undefined) {
      setProblem(errorMessage(error) ?? t`Could not send the file.`);
      return;
    }
    await queryClient.invalidateQueries({ queryKey: DISTRIBUTION_KEY });
    onClose();
  }

  return (
    <Modal
      title={t`Distribute version ${number} to printers`}
      isOpen
      onOpenChange={(open) => !open && onClose()}
    >
      <div className="flex flex-col gap-4">
        <p className="m-0 text-muted">
          <span className="font-medium text-text">{plateName}</span>, {size(sizeBytes)}
        </p>
        <ul className="m-0 flex list-none flex-col p-0">
          {rows.map((row) => (
            <li
              key={row.id}
              className="grid grid-cols-1 items-center gap-x-3 border-rule border-t py-1 desk:grid-cols-2"
            >
              <Checkbox
                isSelected={isOn(row)}
                isDisabled={row.blocked}
                onChange={(on) => toggle(row, on)}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="flex flex-wrap gap-x-2">
                    <span className="font-medium">{row.label}</span>
                    {placeOf(row.place) !== null && (
                      <span className="text-muted">{placeOf(row.place)}</span>
                    )}
                  </span>
                  <span className="text-meta text-muted">
                    {row.shared ? t`One folder: the file goes once` : row.what}
                  </span>
                </span>
              </Checkbox>
              <span
                className={`pl-8 desk:pl-0 ${
                  row.timing === 'later'
                    ? 'text-pause'
                    : row.timing === 'never'
                      ? 'text-check'
                      : 'font-medium'
                }`}
              >
                {row.when}
              </span>
            </li>
          ))}
        </ul>
        {holders.length > 0 && (
          <p className="m-0 flex items-center gap-2 text-muted">
            <CheckmarkFilled size={16} aria-hidden="true" className="shrink-0 text-done" />
            {t`Already on ${names}.`}
          </p>
        )}
        {problem !== null && <Alert tone="error">{problem}</Alert>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-muted">{t`${nowCount} now, ${laterCount} later`}</span>
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button variant="brass" isDisabled={count === 0} isPending={pending} onPress={send}>
            {t({
              message: plural(count, {
                one: 'Send to # printer',
                other: 'Send to # printers',
              }),
            })}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
