import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, printRun, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { FarmCounts } from './KioskOverview.tsx';

function hot(name: string, job: string): PrinterView {
  const view = printer({ name, state: 'heating' });
  const heater = {
    id: 'heater_bed',
    kind: 'bed',
    temperature: 60,
    target: 60,
    power: 0.3,
    maxPower: 1,
  };
  return {
    ...view,
    snapshot: { ...view.snapshot, heaters: [heater], job: { ...view.snapshot.job, state: job } },
  };
}

describe('the kiosk’s counts', () => {
  it('counts heat with no print behind it apart from heating for a print', async () => {
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/print-runs') return { status: 200, body: [] };
      return { status: 404 };
    });
    renderInApp(
      <FarmCounts
        printers={[hot('Mittens', 'printing'), hot('Tigger', 'error')]}
        needYou={0}
        now={TEST_NOW}
      />,
      { fetch, clock: new FakeClock(TEST_NOW) },
    );
    const row = (name: string) =>
      screen.getAllByRole('listitem').find((item) => item.textContent?.startsWith(name));
    await waitFor(() => expect(row('Heaters on, no print')).toHaveTextContent('1'));
    expect(within(row('Heating') as HTMLElement).getByText('1')).toBeInTheDocument();
  });

  it('counts the heat of a printer’s own preparation as heating for a print', async () => {
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/print-runs') return { status: 200, body: [] };
      return { status: 404 };
    });
    const until = (ms: number) => new Date(TEST_NOW.getTime() + ms).toISOString();
    renderInApp(
      <FarmCounts
        printers={[
          { ...hot('Whiskers', 'standby'), preparedUntil: until(60_000) },
          { ...hot('Tigger', 'standby'), preparedUntil: until(-1000) },
        ]}
        needYou={0}
        now={TEST_NOW}
      />,
      { fetch, clock: new FakeClock(TEST_NOW) },
    );
    const row = (name: string) =>
      screen.getAllByRole('listitem').find((item) => item.textContent?.startsWith(name));
    await waitFor(() => expect(row('Heaters on, no print')).toHaveTextContent('1'));
    expect(within(row('Heating') as HTMLElement).getByText('1')).toBeInTheDocument();
  });

  it('counts a bed measurement apart from heating and from heat with no print', async () => {
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/print-runs') return { status: 200, body: [] };
      return { status: 404 };
    });
    const whiskers = hot('Whiskers', 'standby');
    const measuring = {
      ...whiskers,
      bedLevel: {
        ...whiskers.bedLevel,
        running: { trigger: 'automatic', phase: 'soaking', startedAt: TEST_NOW.toISOString() },
      },
    } as PrinterView;
    renderInApp(<FarmCounts printers={[measuring]} needYou={0} now={TEST_NOW} />, {
      fetch,
      clock: new FakeClock(TEST_NOW),
    });
    const row = (name: string) =>
      screen.getAllByRole('listitem').find((item) => item.textContent?.startsWith(name));
    await waitFor(() => expect(row('Measuring the bed')).toHaveTextContent('1'));
    expect(row('Heaters on, no print')).toBeUndefined();
    expect(within(row('Heating') as HTMLElement).getByText('0')).toBeInTheDocument();
  });

  it('counts a printer whose start sends its file apart from idle ones', async () => {
    const luna = printer({ id: 'p-luna', name: 'Luna' });
    const tom = printer({ id: 'p-tom', name: 'Tom' });
    const ginger = printer({ id: 'p-ginger', name: 'Ginger' });
    const fetch = fakeFetch((_method, path, _body, query) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/print-runs' && query.get('open') === 'true') {
        return {
          status: 200,
          body: [
            printRun({ printerId: tom.id, state: 'uploading' }),
            printRun({ id: 'run-2', printerId: luna.id, state: 'waiting_for_power' }),
          ],
        };
      }
      return { status: 404 };
    });
    renderInApp(<FarmCounts printers={[luna, tom, ginger]} needYou={0} now={TEST_NOW} />, {
      fetch,
      clock: new FakeClock(TEST_NOW),
    });
    const row = (name: string) =>
      screen.getAllByRole('listitem').find((item) => item.textContent?.startsWith(name));
    await waitFor(() => expect(row('Waiting to start')).toHaveTextContent('2'));
    expect(row('Idle')).toHaveTextContent('1');
  });

  it('shows no row of starts while none waits', async () => {
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/print-runs') return { status: 200, body: [] };
      return { status: 404 };
    });
    renderInApp(<FarmCounts printers={[printer()]} needYou={0} now={TEST_NOW} />, {
      fetch,
      clock: new FakeClock(TEST_NOW),
    });
    const row = (name: string) =>
      screen.getAllByRole('listitem').find((item) => item.textContent?.startsWith(name));
    await waitFor(() => expect(row('Idle')).toHaveTextContent('1'));
    expect(row('Waiting to start')).toBeUndefined();
  });
});
