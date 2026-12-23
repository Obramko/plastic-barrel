import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ExternalServices } from './ExternalServices.tsx';

const clock = new FakeClock(TEST_NOW);

const SPOOLMAN = {
  id: '00000000-0000-4000-8000-00000000c001',
  type: 'spoolman',
  name: 'Spoolman',
  url: 'http://spoolman.local:7912',
  username: null,
  passwordSet: false,
  insecure: false,
};

const tabby: NonNullable<PrinterView['spool']> = {
  id: '7',
  filamentId: 'f-tabby',
  material: 'PLA',
  colour: 'E07020',
  remainingG: 412,
  spoolmanG: 412,
  correction: null,
  initialG: 1000,
  source: 'spoolman',
  filamentName: 'Tabby',
  vendor: 'Purr Plastics',
  multiColourHexes: null,
  multiColourKind: null,
  comment: 'dried 12.12',
};

function serve({
  configured = true,
  printers = [] as PrinterView[],
}: {
  configured?: boolean;
  printers?: PrinterView[];
} = {}) {
  const saved: unknown[] = [];
  const fetch = fakeFetch((method, path, sent) => {
    if (path === '/api/settings' && method === 'GET') {
      return { status: 200, body: { farm: {}, mine: {}, effective: { language: 'en' } } };
    }
    if (path === '/api/settings/farm' && method === 'PUT') {
      saved.push(sent);
      return { status: 200, body: { farm: sent, mine: {}, effective: { language: 'en' } } };
    }
    if (path === '/api/external-services') {
      return {
        status: 200,
        body: {
          services: configured ? [SPOOLMAN] : [],
          spoolman: {
            status: configured ? 'available' : 'unconfigured',
            readAt: null,
            filaments: null,
            spools: null,
          },
          printers: [],
        },
      };
    }
    if (path === '/api/printers') return { status: 200, body: printers };
    if (path === '/api/named-colours') {
      return {
        status: 200,
        body: [
          {
            id: '00000000-0000-4000-8000-0000000000c1',
            name: 'ginger',
            hex: '#e07020',
            filamentIds: ['f-tabby'],
          },
        ],
      };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
  return { fetch, saved };
}

describe('how to show a spool, under the Spoolman card', () => {
  it('shows a spool loaded on a printer as the example, redrawn as the choices change', async () => {
    const user = userEvent.setup();
    const { fetch } = serve({ printers: [printer({ spool: tabby })] });
    renderInApp(<ExternalServices />, { clock, fetch });
    const form = await screen.findByRole('form', { name: 'How to show a spool' });
    expect(await within(form).findByText('Tabby PLA')).toBeInTheDocument();
    const details = within(form).getByTestId('spool-label-details');
    expect(details).toHaveTextContent('Purr Plastics · №7 · ≈ 412 g left');

    await user.click(within(form).getByRole('radio', { name: 'Farm colour name' }));
    expect(within(form).getByText('PLA, ginger')).toBeInTheDocument();
    await user.click(within(form).getByRole('checkbox', { name: 'Maker' }));
    await user.click(within(form).getByRole('checkbox', { name: 'Spool comment from Spoolman' }));
    expect(within(form).getByTestId('spool-label-details')).toHaveTextContent(
      '№7 · dried 12.12 · ≈ 412 g left',
    );
  });

  it('saves the choices for the farm', async () => {
    const user = userEvent.setup();
    const { fetch, saved } = serve();
    renderInApp(<ExternalServices />, { clock, fetch });
    const form = await screen.findByRole('form', { name: 'How to show a spool' });
    await user.click(within(form).getByRole('radio', { name: 'Farm colour name' }));
    await user.click(within(form).getByRole('checkbox', { name: 'Spool number in Spoolman' }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(saved).toEqual([
        {
          spoolTitle: 'colourName',
          spoolShowVendor: 'on',
          spoolShowNumber: 'off',
          spoolShowComment: 'off',
        },
      ]),
    );
  });

  it('draws a cat-toy example when no printer holds a spool', async () => {
    const { fetch } = serve();
    renderInApp(<ExternalServices />, { clock, fetch });
    const form = await screen.findByRole('form', { name: 'How to show a spool' });
    expect(await within(form).findByText('Whiskers Red PETG')).toBeInTheDocument();
    expect(within(form).getByText(/No printer has a spool on now/)).toBeInTheDocument();
  });

  it('is not there while the farm has no Spoolman', async () => {
    const { fetch } = serve({ configured: false });
    renderInApp(<ExternalServices />, { clock, fetch });
    await screen.findByRole('form', { name: 'Add Spoolman' });
    expect(screen.queryByRole('form', { name: 'How to show a spool' })).toBeNull();
  });
});
