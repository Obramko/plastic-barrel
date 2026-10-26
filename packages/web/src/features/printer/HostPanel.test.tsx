import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { type HostInfo, HostPanel } from './HostPanel.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));
const MITTENS = '00000000-0000-4000-8000-000000000031';

const host: HostInfo = {
  hostname: 'mittens',
  distribution: 'Debian GNU/Linux 12 (bookworm)',
  versions: { klipper: 'v0.12.0-sim', moonraker: 'v0.9.3-sim' },
  cpu: {
    model: 'Cat board 4 Rev 1.0',
    cores: 4,
    usagePercent: 37.5,
    coreUsagePercent: [50, 25, 40, 35],
    temperature: 45.2,
  },
  memory: { totalKb: 3_906_250, usedKb: 976_563, availableKb: 2_929_687 },
  disk: { totalBytes: 31_000_000_000, usedBytes: 6_200_000_000, freeBytes: 24_800_000_000 },
  network: [
    {
      name: 'wlan0',
      addresses: ['192.0.2.31', '2001:db8::31'],
      rxBytes: 123_456_789,
      txBytes: 654_321,
      bytesPerSecond: 2048,
    },
  ],
  uptimeS: 101_000,
};

function serve(answer: HostInfo) {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === `/api/printers/${MITTENS}/host`) return { status: 200, body: answer };
    return { status: 404, body: { error: 'not here' } };
  });
}

/** The value next to a term of the panel's description list. */
function shownFor(region: HTMLElement, term: string): string | null {
  const dt = within(region).getByText(term, { selector: 'dt' });
  return dt.nextElementSibling?.textContent ?? null;
}

afterEach(() => activateLocale('en'));

describe('host panel', () => {
  it('tells what the host reports about itself', async () => {
    renderInApp(<HostPanel printerId={MITTENS} />, { clock, fetch: serve(host) });
    const region = await screen.findByRole('region', { name: 'Host' });
    await within(region).findByText('mittens');
    expect(shownFor(region, 'Operating system')).toBe('Debian GNU/Linux 12 (bookworm)');
    expect(shownFor(region, 'Klipper')).toBe('v0.12.0-sim');
    expect(shownFor(region, 'Moonraker')).toBe('v0.9.3-sim');
    expect(shownFor(region, 'CPU')).toBe('Cat board 4 Rev 1.0, 4 cores');
    expect(shownFor(region, 'CPU usage')).toBe('37.5%, per core 50%, 25%, 40%, 35%');
    expect(shownFor(region, 'CPU temperature')).toBe('45.2 °C');
    expect(shownFor(region, 'Memory')).toBe('1 GB of 4 GB used');
    expect(shownFor(region, 'Disk')).toBe('6.2 GB of 31 GB used, 24.8 GB free');
    expect(shownFor(region, 'Uptime')).toBe('1 day 4 hr');
    expect(shownFor(region, 'wlan0')).toBe(
      '192.0.2.31, 2001:db8::31 · received 123.5 MB, sent 654.3 kB',
    );
  });

  it('shows a dash for what the host has not said', async () => {
    renderInApp(<HostPanel printerId={MITTENS} />, {
      clock,
      fetch: serve({
        ...host,
        hostname: null,
        distribution: null,
        memory: null,
        disk: null,
        network: [],
        uptimeS: null,
        cpu: {
          model: null,
          cores: null,
          usagePercent: null,
          coreUsagePercent: [],
          temperature: null,
        },
      }),
    });
    const region = await screen.findByRole('region', { name: 'Host' });
    await within(region).findByText('v0.12.0-sim');
    expect(shownFor(region, 'Host name')).toBe('—');
    expect(shownFor(region, 'Memory')).toBe('—');
    expect(shownFor(region, 'CPU usage')).toBe('—');
  });

  it('speaks Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<HostPanel printerId={MITTENS} />, { clock, fetch: serve(host) });
    const region = await screen.findByRole('region', { name: 'Хост' });
    await within(region).findByText('mittens');
    expect(shownFor(region, 'Операційна система')).toBe('Debian GNU/Linux 12 (bookworm)');
    expect(shownFor(region, 'Процесор')).toBe('Cat board 4 Rev 1.0, 4 ядра');
  });
});
