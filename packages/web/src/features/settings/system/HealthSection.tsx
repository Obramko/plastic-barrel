import { ConnectionSignal, ConnectionSignalOff } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { type Api, ApiError, useApi } from '../../../app/api.ts';
import { useNow } from '../../../app/clock.ts';
import { useDates } from '../../../app/dates.ts';
import { useBytes, useDuration } from '../../../app/units.ts';
import { Section } from '../../../ui/Section.tsx';
import { StatusMark } from '../../../ui/StatusMark.tsx';

type Health = paths['/api/system/health']['get']['responses'][200]['content']['application/json'];
type PrinterEvents = Health['printers'][number];

/** How often the open Health section asks again. */
const REFRESH_MS = 10_000;

export function healthQuery(api: Api) {
  return queryOptions({
    queryKey: ['system', 'health'] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/system/health');
      if (data === undefined) throw new ApiError('GET /api/system/health', response.status);
      return data;
    },
    refetchInterval: REFRESH_MS,
  });
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-0.5 border-rule border-t py-1.5 first:border-t-0">
      <dt className="w-48 shrink-0 text-muted">{term}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </div>
  );
}

function useMs(): (ms: number) => string {
  const { i18n } = useLingui();
  return (ms) =>
    i18n.number(ms, {
      style: 'unit',
      unit: 'millisecond',
      unitDisplay: 'short',
      maximumFractionDigits: 1,
    });
}

/** "14:02" today, "3 Nov, 14:02" before, in the reader's zone. */
function useWhen(): (at: string) => string {
  const dates = useDates();
  const now = useNow(60_000);
  return (at) => {
    const when = new Date(at);
    return dates.day(when) === dates.day(now)
      ? dates.time(when)
      : dates.format(when, {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        });
  };
}

function ServerPart({ server }: { server: Health['server'] }) {
  const { t } = useLingui();
  const bytes = useBytes();
  const duration = useDuration();
  const ms = useMs();
  const when = useWhen();
  const delay = server.loopDelay;
  return (
    <Section title={t`Server`} divider={false}>
      <dl className="m-0 flex flex-col">
        <Row term={t`Version`}>
          <span className="mono">
            {server.version}
            {server.commit === null ? '' : ` · ${server.commit}`}
          </span>
          <span className="text-muted"> · Node.js {server.node}</span>
        </Row>
        <Row term={t`Running since`}>
          {when(server.startedAt)}
          <span className="text-muted"> · {duration(server.uptimeS)}</span>
        </Row>
        <Row term={t`Memory`}>
          <span className="mono">{bytes(server.memory.rssBytes)}</span>
          <span className="text-muted">
            {' · '}
            <Trans>
              program data {bytes(server.memory.heapUsedBytes)} of{' '}
              {bytes(server.memory.heapTotalBytes)}
            </Trans>
          </span>
        </Row>
        <Row term={t`Event loop delay`}>
          {delay === null ? (
            <span className="text-muted">
              <Trans>Not measured yet</Trans>
            </span>
          ) : (
            <>
              <span className="mono">
                {ms(delay.p50Ms)} / {ms(delay.p99Ms)} / {ms(delay.maxMs)}
              </span>
              <p className="m-0 max-w-prose text-meta text-muted">
                <Trans>
                  Median, 99th percentile and longest over the last minute: how late the server got
                  to its work. Steady values above 100 ms mean it does not keep up.
                </Trans>
              </p>
            </>
          )}
        </Row>
      </dl>
    </Section>
  );
}

function StoragePart({ storage }: { storage: Health['storage'] }) {
  const { t } = useLingui();
  const bytes = useBytes();
  const { database, files, volume } = storage;
  return (
    <Section title={t`Storage`}>
      <dl className="m-0 flex flex-col">
        <Row term={t`Database`}>
          <span className="mono">{bytes(database.bytes)}</span>
          {database.tables.length > 0 && (
            <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0 text-meta text-muted">
              {database.tables.map((table) => (
                <li key={table.name}>
                  <span className="mono">{table.name}</span> · {bytes(table.bytes)}
                </li>
              ))}
            </ul>
          )}
        </Row>
        <Row term={t`Stored files`}>
          {files.backends.length === 0 ? (
            <span className="text-muted">
              <Trans>None yet</Trans>
            </span>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {files.backends.map((backend) => (
                <li key={backend.backend}>
                  {backend.backend === 'disk' ? t`On disk` : t`In the database`}:{' '}
                  <span className="mono">{bytes(backend.bytes)}</span>
                  <span className="text-muted">
                    {' · '}
                    {plural(backend.files, { one: '# file', other: '# files' })}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {files.unused > 0 && (
            <p className="m-0 text-meta text-muted">
              {plural(files.unused, {
                one: '# file nothing uses; the hourly cleanup removes it.',
                other: '# files nothing uses; the hourly cleanup removes them.',
              })}
            </p>
          )}
        </Row>
        <Row term={t`Files volume`}>
          {volume === null ? (
            <span className="text-muted">
              <Trans>No disk storage</Trans>
            </span>
          ) : (
            <Trans>
              {bytes(volume.freeBytes)} free of {bytes(volume.totalBytes)}
            </Trans>
          )}
        </Row>
      </dl>
    </Section>
  );
}

function PrinterLine({ printer }: { printer: PrinterEvents }) {
  const { t, i18n } = useLingui();
  const ms = useMs();
  const when = useWhen();
  const online = printer.connection === 'online';
  const facts: string[] = [];
  if (printer.lastEventAt === null) {
    facts.push(t`No events in the last 15 minutes`);
  } else {
    const perMinute = i18n.number(printer.eventsPerMinute, { maximumFractionDigits: 1 });
    facts.push(t`${printer.eventsLastMinute} in the last minute`);
    facts.push(t`${perMinute} a minute over 15 minutes`);
    facts.push(t`last at ${when(printer.lastEventAt)}`);
  }
  if (printer.waitMaxMs !== null && printer.waitP95Ms !== null) {
    facts.push(t`waits: 95% within ${ms(printer.waitP95Ms)}, longest ${ms(printer.waitMaxMs)}`);
  }
  if (printer.queued > 0) {
    facts.push(plural(printer.queued, { one: '# waiting now', other: '# waiting now' }));
  }
  return (
    <li className="flex flex-col gap-0.5 border-rule border-t py-2 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="break-words font-medium">{printer.name}</span>
        <StatusMark
          icon={online ? ConnectionSignal : ConnectionSignalOff}
          label={online ? t`Online` : t`Not connected`}
          tone={online ? 'text-muted' : 'text-off'}
          truncate={false}
          className="text-meta"
        />
      </div>
      <span className="text-meta text-muted tabular-nums">{facts.join(' · ')}</span>
    </li>
  );
}

function PrintersPart({ printers }: { printers: Health['printers'] }) {
  const { t } = useLingui();
  return (
    <Section title={t`Printer events`}>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          What each printer sent and how long its events waited before the manager handled them,
          over the last 5 minutes. Long waits mean the manager falls behind.
        </Trans>
      </p>
      {printers.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No printers.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {printers.map((printer) => (
            <PrinterLine key={printer.id} printer={printer} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function QueuesPart({ queues }: { queues: Health['queues'] }) {
  const { t } = useLingui();
  const bytes = useBytes();
  const ms = useMs();
  const when = useWhen();
  const { scheduler, dispatchJobs, notifications, eventStreams, uploadSessions } = queues;
  const modes: Record<string, string> = {
    off: t`off`,
    shadow: t`shadow`,
    on: t`on`,
  };
  const failed = scheduler.failedLastHour;
  const runs = plural(scheduler.runsLastHour, {
    one: '# run in the last hour',
    other: '# runs in the last hour',
  });
  return (
    <Section title={t`Queues and delays`}>
      <dl className="m-0 flex flex-col">
        <Row term={t`Scheduler`}>
          <span>{modes[scheduler.mode] ?? scheduler.mode}</span>
          <span className="text-muted">
            {' · '}
            {failed > 0 ? t`${runs}, ${failed} failed` : runs}
          </span>
          {scheduler.lastRun !== null && (
            <p className="m-0 text-meta text-muted">
              <Trans>
                Last run at {when(scheduler.lastRun.at)}, took {ms(scheduler.lastRun.tookMs)}
              </Trans>
              {scheduler.lastRun.failed && (
                <>
                  {' · '}
                  <Trans>failed</Trans>
                </>
              )}
              {scheduler.waiting > 0 && (
                <>
                  {' · '}
                  {plural(scheduler.waiting, {
                    one: '# event waits for the next run',
                    other: '# events wait for the next run',
                  })}
                </>
              )}
            </p>
          )}
        </Row>
        <Row term={t`Scheduled starts`}>
          {dispatchJobs.running === 0 ? (
            <Trans>None</Trans>
          ) : (
            plural(dispatchJobs.running, { one: '# under way', other: '# under way' })
          )}
        </Row>
        <Row term={t`Notifications`}>
          <Trans>
            {notifications.open} open, {notifications.raisedLastHour} raised in the last hour
          </Trans>
        </Row>
        <Row term={t`Live connections`}>
          {plural(eventStreams.clients, {
            one: '# browser, kiosk or bot',
            other: '# browsers, kiosks and bots',
          })}
          {eventStreams.tokens > 0 && (
            <span className="text-muted">
              {' · '}
              {plural(eventStreams.tokens, {
                one: '# with an access token',
                other: '# with access tokens',
              })}
            </span>
          )}
        </Row>
        <Row term={t`Uploads in parts`}>
          {uploadSessions.open === 0 ? (
            <Trans>None</Trans>
          ) : (
            <>
              {plural(uploadSessions.open, { one: '# open', other: '# open' })}
              <span className="text-muted">
                {' · '}
                <Trans>{bytes(uploadSessions.bytes)} on disk</Trans>
              </span>
            </>
          )}
        </Row>
      </dl>
    </Section>
  );
}

/**
 * The manager's own health (F31): the server, storage, each printer's event stream and the queues.
 * Read only; asks again every 10 seconds while it is open.
 */
export function HealthSection() {
  const api = useApi();
  const health = useQuery(healthQuery(api));
  if (health.data === undefined) {
    return (
      <p role={health.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {health.isError ? (
          <Trans>Could not read the health of the manager.</Trans>
        ) : (
          <Trans>Reading the health of the manager…</Trans>
        )}
      </p>
    );
  }
  const data = health.data;
  return (
    <div className="flex max-w-[62.5rem] flex-col gap-6">
      <ServerPart server={data.server} />
      <StoragePart storage={data.storage} />
      <PrintersPart printers={data.printers} />
      <QueuesPart queues={data.queues} />
    </div>
  );
}
