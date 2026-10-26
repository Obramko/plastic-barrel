import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { Panel } from './panels.tsx';

/** What a printer's host reports about itself (`GET /api/printers/{id}/host`). */
export type HostInfo =
  paths['/api/printers/{id}/host']['get']['responses'][200]['content']['application/json'];

/** The live parts follow the printer about once a second; this is often enough for a person. */
const HOST_REFRESH_MS = 10_000;

export function hostQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...PRINTERS_KEY, id, 'host'] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/host', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET host', response.status);
      return data;
    },
    refetchInterval: HOST_REFRESH_MS,
  });
}

const BYTE_UNITS = [
  ['terabyte', 1e12],
  ['gigabyte', 1e9],
  ['megabyte', 1e6],
  ['kilobyte', 1e3],
] as const;

/** Sizes and amounts of data in the reader's language, such as "6.2 GB" or "812 byte". */
export function useBytes(): (bytes: number) => string {
  const { i18n } = useLingui();
  return (bytes) => {
    const [unit, size] = BYTE_UNITS.find(([, size]) => bytes >= size) ?? ['byte', 1];
    return i18n.number(bytes / size, { style: 'unit', unit, maximumFractionDigits: 1 });
  };
}

function useDuration(): (seconds: number) => string {
  const { i18n } = useLingui();
  return (seconds) => {
    const unit = (value: number, name: 'day' | 'hour' | 'minute') =>
      i18n.number(value, { style: 'unit', unit: name, unitDisplay: 'short' });
    const days = Math.floor(seconds / 86_400);
    const hours = Math.floor((seconds % 86_400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (days > 0) return `${unit(days, 'day')} ${unit(hours, 'hour')}`;
    if (hours > 0) return `${unit(hours, 'hour')} ${unit(minutes, 'minute')}`;
    return unit(minutes, 'minute');
  };
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-3 border-rule border-t py-1.5 first:border-t-0">
      <dt className="w-40 shrink-0 text-muted">{term}</dt>
      <dd className="m-0 min-w-0 break-words">{children ?? '—'}</dd>
    </div>
  );
}

function Details({ host }: { host: HostInfo }) {
  const { i18n, t } = useLingui();
  const bytes = useBytes();
  const duration = useDuration();
  const percent = (value: number) =>
    i18n.number(value / 100, { style: 'percent', maximumFractionDigits: 1 });
  const { cpu, memory, disk } = host;

  const model =
    cpu.model === null
      ? null
      : cpu.cores === null
        ? cpu.model
        : `${cpu.model}, ${t({ message: plural(cpu.cores, { one: '# core', other: '# cores' }) })}`;
  const usage =
    cpu.usagePercent === null
      ? null
      : cpu.coreUsagePercent.length === 0
        ? percent(cpu.usagePercent)
        : t`${percent(cpu.usagePercent)}, per core ${cpu.coreUsagePercent.map(percent).join(', ')}`;
  const temperature =
    cpu.temperature === null
      ? null
      : i18n.number(cpu.temperature, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  return (
    <dl className="m-0">
      <Row term={t`Host name`}>{host.hostname}</Row>
      <Row term={t`Operating system`}>{host.distribution}</Row>
      <Row term="Klipper">{host.versions.klipper}</Row>
      <Row term="Moonraker">{host.versions.moonraker}</Row>
      <Row term={t`CPU`}>{model}</Row>
      <Row term={t`CPU usage`}>{usage}</Row>
      <Row term={t`CPU temperature`}>{temperature === null ? null : t`${temperature} °C`}</Row>
      <Row term={t`Memory`}>
        {memory === null
          ? null
          : t`${bytes(memory.usedKb * 1024)} of ${bytes(memory.totalKb * 1024)} used`}
      </Row>
      <Row term={t`Disk`}>
        {disk === null
          ? null
          : t`${bytes(disk.usedBytes)} of ${bytes(disk.totalBytes)} used, ${bytes(disk.freeBytes)} free`}
      </Row>
      <Row term={t`Uptime`}>{host.uptimeS === null ? null : duration(host.uptimeS)}</Row>
      {host.network.map((iface) => {
        const traffic =
          iface.rxBytes === null || iface.txBytes === null
            ? null
            : t`received ${bytes(iface.rxBytes)}, sent ${bytes(iface.txBytes)}`;
        const parts = [iface.addresses.join(', '), traffic].filter(
          (part): part is string => part !== null && part !== '',
        );
        return (
          <Row key={iface.name} term={iface.name}>
            {parts.length === 0 ? null : parts.join(' · ')}
          </Row>
        );
      })}
    </dl>
  );
}

/**
 * What the computer that runs the printer software reports about itself (spec 4.14): its OS, the
 * printer software versions, CPU, memory, disk, network and uptime.
 */
export function HostPanel({ printerId }: { printerId: string }) {
  const { t } = useLingui();
  const host = useQuery(hostQuery(useApi(), printerId));
  return (
    <Panel title={t`Host`}>
      {host.data === undefined ? (
        <p className="m-0 text-muted">
          {host.isError ? (
            <Trans>Could not load the host details.</Trans>
          ) : (
            <Trans>Loading the host details…</Trans>
          )}
        </p>
      ) : (
        <Details host={host.data} />
      )}
    </Panel>
  );
}
