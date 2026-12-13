import {
  type CarbonIconType,
  CheckmarkOutline,
  CircleDash,
  ConnectionSignalOff,
  MisuseOutline,
  TrashCan,
  WarningAlt,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import {
  type CameraFeedRow,
  type CameraFeedStatus,
  cameraFeedsQuery,
  type FeedAction,
  type LeftoverWebcam,
  useCameraFeedActions,
} from '../../app/cameraFeeds.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';

const ICONS: Record<CameraFeedStatus, { icon: CarbonIconType; tone: string }> = {
  on: { icon: CheckmarkOutline, tone: 'text-done' },
  off: { icon: CircleDash, tone: 'text-muted' },
  not_mjpeg: { icon: CircleDash, tone: 'text-muted' },
  waiting: { icon: ConnectionSignalOff, tone: 'text-off' },
  removing: { icon: ConnectionSignalOff, tone: 'text-off' },
  removed_on_printer: { icon: WarningAlt, tone: 'text-check' },
  camera_gone: { icon: WarningAlt, tone: 'text-check' },
  failed: { icon: MisuseOutline, tone: 'text-err' },
};

/** Which buttons a camera offers in each status. */
const OFFERS: Record<CameraFeedStatus, { on: boolean; off: boolean }> = {
  on: { on: false, off: true },
  off: { on: true, off: false },
  not_mjpeg: { on: false, off: false },
  waiting: { on: false, off: true },
  removing: { on: false, off: false },
  removed_on_printer: { on: true, off: true },
  camera_gone: { on: false, off: true },
  failed: { on: true, off: true },
};

function useStatusNames(): Record<CameraFeedStatus, string> {
  const { t } = useLingui();
  return {
    on: t`On`,
    off: t`Off`,
    not_mjpeg: t`Not MJPEG, cannot be relayed`,
    waiting: t`Waiting for the printer`,
    removing: t`Removing when the printer is back`,
    removed_on_printer: t`Removed on the printer`,
    camera_gone: t`Camera is gone`,
    failed: t`Could not write to the printer`,
  };
}

interface PrinterGroup {
  printerId: string;
  printerName: string;
  rows: CameraFeedRow[];
  leftovers: LeftoverWebcam[];
}

function groups(rows: CameraFeedRow[], leftovers: LeftoverWebcam[]): PrinterGroup[] {
  const found = new Map<string, PrinterGroup>();
  const group = (printerId: string, printerName: string) => {
    let one = found.get(printerId);
    if (one === undefined) {
      one = { printerId, printerName, rows: [], leftovers: [] };
      found.set(printerId, one);
    }
    return one;
  };
  for (const row of rows) group(row.printerId, row.printerName).rows.push(row);
  for (const leftover of leftovers) {
    group(leftover.printerId, leftover.printerName).leftovers.push(leftover);
  }
  return [...found.values()];
}

/**
 * The cameras Fluidd, Mobileraker and other apps watch through the farm (cameras in other apps
 * spec, section 2): every camera of every printer with its status, and the buttons that turn it on
 * or off.
 */
export function CameraFeeds() {
  const { t } = useLingui();
  const api = useApi();
  const feeds = useQuery(cameraFeedsQuery(api));
  const actions = useCameraFeedActions();
  const names = useStatusNames();
  /** The action running now, as `<kind>:<printer>:<camera or uid>`. */
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<LeftoverWebcam | null>(null);

  async function run(id: string, action: () => Promise<FeedAction>) {
    setPending(id);
    setError(null);
    try {
      const result = await action();
      if (!result.ok) setError(result.error ?? t`The server did not accept the change.`);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(null);
    }
  }

  const data = feeds.data;
  const blocked = data !== undefined && !data.publicUrlSet;
  const anyOff = data?.rows.some((row) => row.status === 'off') ?? false;

  return (
    <Section
      title={t`Cameras in other apps`}
      divider
      aside={
        data !== undefined && data.rows.length > 0 ? (
          <Button
            variant="plain"
            isDisabled={blocked || !anyOff}
            isPending={pending === 'all'}
            onPress={() => void run('all', () => actions.turnOnAll())}
          >
            <Trans>Turn on for all</Trans>
          </Button>
        ) : undefined
      }
    >
      <p className="m-0 max-w-prose text-meta text-muted">
        <Trans>
          Fluidd, Mobileraker and other apps can show these cameras through the farm. The light
          stays on while one of them shows the camera.
        </Trans>
      </p>
      {blocked && (
        <Alert tone="info">
          <Trans>
            Set the farm's public address first, in{' '}
            <Link to="/settings" search={{ tab: 'general' }} className="text-brass-hi underline">
              General
            </Link>
            .
          </Trans>
        </Alert>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      {data === undefined ? (
        <p role={feeds.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {feeds.isError ? (
            <Trans>Could not load the cameras.</Trans>
          ) : (
            <Trans>Loading the cameras…</Trans>
          )}
        </p>
      ) : data.rows.length === 0 && data.leftovers.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No printer lists a camera.</Trans>
        </p>
      ) : (
        <div className="flex max-w-[62.5rem] flex-col">
          {groups(data.rows, data.leftovers).map((group) => (
            <ul
              key={group.printerId}
              aria-label={group.printerName}
              className="m-0 flex list-none flex-col p-0"
            >
              {group.rows.map((row) => {
                const id = `${row.printerId}:${row.camera}`;
                const offers = OFFERS[row.status];
                const look = ICONS[row.status];
                const label = `${row.printerName} · ${row.camera}`;
                return (
                  <li
                    key={id}
                    className="flex flex-col gap-2 border-rule border-t py-3 desk:flex-row desk:items-center desk:gap-4"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="break-words font-semibold text-text">{label}</span>
                      <StatusMark
                        icon={look.icon}
                        tone={look.tone}
                        label={names[row.status]}
                        truncate={false}
                      />
                      {row.failure !== null && (
                        <span className="break-words text-meta text-muted">{row.failure}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {offers.on && (
                        <Button
                          variant="plain"
                          isDisabled={blocked}
                          isPending={pending === `on:${id}`}
                          aria-label={t`Turn on ${label}`}
                          onPress={() =>
                            void run(`on:${id}`, () => actions.turnOn(row.printerId, row.camera))
                          }
                        >
                          <Trans>Turn on</Trans>
                        </Button>
                      )}
                      {offers.off && (
                        <Button
                          variant="quiet"
                          isPending={pending === `off:${id}`}
                          aria-label={t`Turn off ${label}`}
                          onPress={() =>
                            void run(`off:${id}`, () => actions.turnOff(row.printerId, row.camera))
                          }
                        >
                          <Trans>Turn off</Trans>
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
              {group.leftovers.map((leftover) => (
                <li
                  key={leftover.uid}
                  className="flex flex-col gap-2 border-rule border-t py-3 desk:flex-row desk:items-center desk:gap-4"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="break-words font-semibold text-text">
                      {leftover.printerName} · {leftover.name}
                    </span>
                    <StatusMark
                      icon={WarningAlt}
                      tone="text-check"
                      label={t`Old farm entry, does not work`}
                      truncate={false}
                    />
                  </div>
                  <Button
                    variant="quietDanger"
                    aria-label={t`Remove ${leftover.name} from ${leftover.printerName}`}
                    onPress={() => setRemoving(leftover)}
                  >
                    <Trans>Remove</Trans>
                  </Button>
                </li>
              ))}
            </ul>
          ))}
        </div>
      )}
      <ConfirmDialog
        isOpen={removing !== null}
        onClose={() => setRemoving(null)}
        tone="danger"
        confirmIcon={TrashCan}
        title={t`Remove ${removing?.name ?? ''} from ${removing?.printerName ?? ''}?`}
        confirmLabel={t`Remove entry`}
        onConfirm={async () => {
          if (removing === null) return null;
          const result = await actions.removeLeftover(removing.printerId, removing.uid);
          return result.ok ? null : (result.error ?? t`The printer did not remove the entry.`);
        }}
      >
        <Trans>The printer's webcam list loses this entry. It does not work with this farm.</Trans>
      </ConfirmDialog>
    </Section>
  );
}
