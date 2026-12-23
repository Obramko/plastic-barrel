import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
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

const PRINTERS = [
  { id: 'p1', name: 'Luna', check: 'same' },
  { id: 'p2', name: 'Mittens', check: 'other' },
  { id: 'p3', name: 'Socks', check: 'unknown' },
];

function serve(body: unknown, onPost?: (body: unknown) => { status: number; body?: unknown }) {
  return fakeFetch((method, path, sent) => {
    if (path === '/api/settings') {
      return {
        status: 200,
        body: { farm: {}, mine: {}, effective: { language: 'en', timeZone: 'UTC' } },
      };
    }
    if (path === '/api/external-services' && method === 'GET') return { status: 200, body };
    if (path === '/api/external-services' && method === 'POST' && onPost !== undefined) {
      return onPost(sent);
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

describe('external services', () => {
  it('the add button for a second Spoolman is off and says why', async () => {
    renderInApp(<ExternalServices />, {
      clock,
      fetch: serve({
        services: [SPOOLMAN],
        spoolman: {
          status: 'available',
          readAt: '2026-10-26T23:41:00Z',
          filaments: 13,
          spools: 14,
        },
        printers: PRINTERS,
      }),
    });
    const card = await screen.findByRole('article', { name: 'Spoolman' });
    expect(card).toHaveTextContent('Reachable');
    expect(card).toHaveTextContent('Read at 23:41: 13 filaments and 14 spools.');
    expect(screen.getByRole('button', { name: 'Add a Spoolman' })).toBeDisabled();
    expect(screen.getByText(/The farm already has a Spoolman/)).toBeInTheDocument();
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(
      rows.map((row) => row.querySelectorAll('td')[1]?.firstElementChild?.textContent),
    ).toEqual(['Same', 'Uses another Spoolman', 'No Spoolman']);
  });

  it('turns on archiving an empty spool and correcting the weight for the farm', async () => {
    const user = userEvent.setup();
    const saved: unknown[] = [];
    const settings = (farm: object) => ({
      status: 200,
      body: { farm, mine: {}, effective: { language: 'en', timeZone: 'UTC' } },
    });
    const fetch = fakeFetch((method, path, sent) => {
      if (path === '/api/settings' && method === 'GET') {
        return settings({ spoolAutoArchive: 'off', spoolWeightWrite: 'off' });
      }
      if (path === '/api/settings/farm' && method === 'PUT') {
        saved.push(sent);
        return settings(sent as object);
      }
      if (path === '/api/external-services') {
        return {
          status: 200,
          body: {
            services: [SPOOLMAN],
            spoolman: { status: 'available', readAt: null, filaments: null, spools: null },
            printers: [],
          },
        };
      }
      return { status: 404, body: { error: 'Not found' } };
    });
    renderInApp(<ExternalServices />, { clock, fetch });
    const form = await screen.findByRole('form', { name: 'Spools taken off a printer' });
    await user.click(within(form).getByRole('switch', { name: /Archive an empty spool/ }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(saved).toEqual([{ spoolAutoArchive: 'on', spoolWeightWrite: 'off' }]),
    );
    await user.click(within(form).getByRole('switch', { name: /Correct the weight in Spoolman/ }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(saved.at(-1)).toEqual({ spoolAutoArchive: 'on', spoolWeightWrite: 'on' }),
    );
  });

  it('a typed GitHub token survives a look at another section', async () => {
    const user = userEvent.setup();
    renderInApp(<ExternalServices initialSection="github" />, {
      clock,
      fetch: serve({ services: [], spoolman: { status: 'unconfigured' }, printers: [] }),
    });
    await user.type(await screen.findByLabelText(/Token/), 'ghp_whiskers');
    await user.click(screen.getByRole('button', { name: 'Spoolman' }));
    expect(await screen.findByRole('form', { name: 'Add Spoolman' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'GitHub' }));
    expect(screen.getByLabelText(/Token/)).toHaveValue('ghp_whiskers');
  });

  it('with Spoolman down the tab says when the farm last read it', async () => {
    renderInApp(<ExternalServices />, {
      clock,
      fetch: serve({
        services: [SPOOLMAN],
        spoolman: {
          status: 'unavailable',
          readAt: '2026-10-26T14:02:00Z',
          filaments: 13,
          spools: 14,
        },
        printers: [],
      }),
    });
    const card = await screen.findByRole('article', { name: 'Spoolman' });
    expect(card).toHaveTextContent('Cannot be reached');
    expect(card).toHaveTextContent(
      'The farm keeps working with the last list it got at 14:02: 13 filaments and 14 spools.',
    );
  });

  it('says so when Spoolman refuses the login, apart from being unreachable', async () => {
    renderInApp(<ExternalServices />, {
      clock,
      fetch: serve({
        services: [{ ...SPOOLMAN, username: 'whiskers', passwordSet: true, insecure: true }],
        spoolman: { status: 'rejected', readAt: null, filaments: null, spools: null },
        printers: [],
      }),
    });
    const card = await screen.findByRole('article', { name: 'Spoolman' });
    expect(card).toHaveTextContent('Login refused');
    expect(card).not.toHaveTextContent('Cannot be reached');
    expect(card).toHaveTextContent('Spoolman refused the login or password');
    expect(card).toHaveTextContent('Signs in as whiskers');
    expect(card).toHaveTextContent('The password travels as plain text');
  });

  it('adds the first Spoolman with its address', async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    renderInApp(<ExternalServices />, {
      clock,
      fetch: serve(
        {
          services: [],
          spoolman: { status: 'unconfigured', readAt: null, filaments: null, spools: null },
          printers: [],
        },
        (body) => {
          sent.push(body);
          return { status: 201, body: SPOOLMAN };
        },
      ),
    });
    const form = await screen.findByRole('form', { name: 'Add Spoolman' });
    expect(screen.getByText(/The farm has no Spoolman/)).toBeInTheDocument();
    await user.type(
      within(form).getByRole('textbox', { name: /Address/ }),
      'http://spoolman.local:7912',
    );
    await user.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(sent).toEqual([
        { type: 'spoolman', name: 'Spoolman', url: 'http://spoolman.local:7912', username: null },
      ]),
    );
  });

  describe('an address with a login in it', () => {
    function renderEmpty(sent: unknown[] = []) {
      renderInApp(<ExternalServices />, {
        clock,
        fetch: serve(
          {
            services: [],
            spoolman: { status: 'unconfigured', readAt: null, filaments: null, spools: null },
            printers: [],
          },
          (body) => {
            sent.push(body);
            return { status: 201, body: SPOOLMAN };
          },
        ),
      });
      return screen.findByRole('form', { name: 'Add Spoolman' });
    }

    it('a pasted address gives its login and password to their fields, over what was there', async () => {
      const user = userEvent.setup();
      const sent: unknown[] = [];
      const form = await renderEmpty(sent);
      await user.type(within(form).getByRole('textbox', { name: /Login/ }), 'mittens');
      await user.click(within(form).getByRole('textbox', { name: /Address/ }));
      await user.paste('http://whiskers:tuna%40treats@spoolman.local:7912');
      expect(within(form).getByRole('textbox', { name: /Address/ })).toHaveValue(
        'http://spoolman.local:7912',
      );
      expect(within(form).getByRole('textbox', { name: /Login/ })).toHaveValue('whiskers');
      expect(within(form).getByLabelText('Password')).toHaveValue('tuna@treats');
      expect(within(form).getByText('Login and password taken from the address.')).toBeVisible();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await user.click(within(form).getByRole('button', { name: 'Add' }));
      await waitFor(() =>
        expect(sent).toEqual([
          {
            type: 'spoolman',
            name: 'Spoolman',
            url: 'http://spoolman.local:7912',
            username: 'whiskers',
            password: 'tuna@treats',
          },
        ]),
      );
    });

    it('a typed address with only a login gives the login when the field is left', async () => {
      const user = userEvent.setup();
      const form = await renderEmpty();
      const address = within(form).getByRole('textbox', { name: /Address/ });
      await user.type(address, 'https://whiskers@spoolman.local/');
      await user.tab();
      expect(address).toHaveValue('https://spoolman.local/');
      expect(within(form).getByRole('textbox', { name: /Login/ })).toHaveValue('whiskers');
      expect(within(form).getByLabelText('Password')).toHaveValue('');
      expect(within(form).getByText('Login taken from the address.')).toBeVisible();
    });

    it('an address with a login sent with Enter goes with the login in its own fields', async () => {
      const user = userEvent.setup();
      const sent: unknown[] = [];
      const form = await renderEmpty(sent);
      await user.type(
        within(form).getByRole('textbox', { name: /Address/ }),
        'http://whiskers:tuna@spoolman.local:7912{Enter}',
      );
      await waitFor(() =>
        expect(sent).toEqual([
          {
            type: 'spoolman',
            name: 'Spoolman',
            url: 'http://spoolman.local:7912',
            username: 'whiskers',
            password: 'tuna',
          },
        ]),
      );
    });

    it('an address without a login is left as it is', async () => {
      const user = userEvent.setup();
      const form = await renderEmpty();
      const address = within(form).getByRole('textbox', { name: /Address/ });
      await user.click(address);
      await user.paste('http://spoolman.local:7912');
      await user.tab();
      expect(address).toHaveValue('http://spoolman.local:7912');
      expect(within(form).getByRole('textbox', { name: /Login/ })).toHaveValue('');
      expect(within(form).queryByText(/taken from the address/)).not.toBeInTheDocument();
    });
  });
});
