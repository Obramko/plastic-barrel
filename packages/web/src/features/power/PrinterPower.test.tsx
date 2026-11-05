import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PowerSourceView } from '../../app/locations.ts';
import { FARM_LOCATION, fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterPower } from './PrinterPower.tsx';

const clock = new FakeClock(TEST_NOW);

const source = (id: string, name: string): PowerSourceView => ({
  id,
  locationId: FARM_LOCATION.id,
  name,
  capacity: 4,
  heating: 0,
  drawing: [],
  serves: { location: false, places: [], printers: [] },
});
const INVERTER = source('00000000-0000-4000-8000-0000000000e1', 'Shelf inverter');
const GENERATOR = source('00000000-0000-4000-8000-0000000000e2', 'Building generator');

const luna = printer({
  name: 'Luna',
  power: { sourceId: INVERTER.id, sourceName: 'Shelf inverter', cost: 1, from: 'place' },
});

describe('the power of a printer', () => {
  it('says what an empty source follows and sets one of its own', async () => {
    const user = userEvent.setup();
    const fetch = fakeFetch((method, path) => {
      if (path === '/api/auth/me') {
        return { status: 200, body: me({ permissions: ['printers.manage', 'printers.view'] }) };
      }
      if (path === '/api/power-sources') return { status: 200, body: [INVERTER, GENERATOR] };
      if (method === 'PATCH') return { status: 200, body: luna };
      return { status: 404 };
    });
    renderInApp(<PrinterPower printer={luna} />, { clock, fetch });
    const section = await screen.findByRole('region', { name: /Power/ });
    const select = await within(section).findByRole('button', { name: /Power source/ });
    expect(select).toHaveTextContent('Follow the place: Shelf inverter');
    await user.click(select);
    await user.click(await screen.findByRole('option', { name: 'Building generator' }));
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/printers/${luna.id}`,
        body: { powerSourceId: GENERATOR.id },
      }),
    );
  });
});
