import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, notification, TEST_NOW, visitResponse } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const FARM = {
  language: 'en',
  timeZone: 'UTC',
  visitToleranceMin: 20,
  visitIntervalMin: 0,
  visitIdleAllowance: 0,
  clearMinS: 15,
  chooseTogetherMin: 10,
  clearMaxS: 90,
  notificationGroupS: 30,
  closedMessages: 'leave',
};

const admin = me({
  permissions: ['notifications.view', 'printers.view', 'settings.manage'],
});

function serve(configured = false, language = 'en', user = admin) {
  let state = { configured, updatedAt: configured ? '2026-10-20T10:00:00.000Z' : null };
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') {
      const farm = { ...FARM, language };
      return { status: 200, body: { farm, mine: {}, effective: farm } };
    }
    if (path === '/api/printers') return { status: 200, body: [] };
    if (path === '/api/visit') return { status: 200, body: visitResponse() };
    if (path === '/api/notifications/unread-count') return { status: 200, body: { count: 1 } };
    if (path === '/api/notifications') {
      return {
        status: 200,
        body: [
          notification({
            kind: 'catalog_rate_limited',
            printerId: null,
            printerName: '',
            reason: 'anonymous',
          }),
        ],
      };
    }
    if (path === '/api/settings/github-token' && method === 'GET')
      return { status: 200, body: state };
    if (path === '/api/settings/github-token' && method === 'PUT') {
      const { token } = body as { token: string | null };
      state =
        token === null
          ? { configured: false, updatedAt: null }
          : { configured: true, updatedAt: TEST_NOW.toISOString() };
      return { status: 200, body: state };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App fetch={fetch} clock={clock} history={history} />);
}

describe('the GitHub token in Farm settings', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await activateLocale('en');
  });

  it('opens on the GitHub section when the address names it', async () => {
    renderAt('/settings?tab=external-services&section=github', serve());
    expect(await screen.findByRole('button', { name: 'GitHub' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('ignores a section the page does not have', async () => {
    renderAt('/settings?tab=external-services&section=cats', serve());
    expect(await screen.findByRole('button', { name: 'Spoolman' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('says what it is for and how to create one, then saves it without showing it back', async () => {
    const fetch = serve();
    renderAt('/settings?tab=external-services', fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'GitHub' }));
    const form = await screen.findByRole('form', { name: 'GitHub token' });
    expect(screen.getByText(/60 times an hour/)).toBeInTheDocument();
    expect(screen.getByText(/A classic token with no scopes is enough/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'How to create a GitHub token' })).toHaveAttribute(
      'href',
      expect.stringContaining('docs.github.com'),
    );
    expect(await screen.findByText('No token is set.')).toBeInTheDocument();

    await user.type(within(form).getByLabelText('Token'), 'ghp_catnip');
    await user.click(within(form).getByRole('button', { name: 'Save the token' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PUT')?.body).toEqual({
        token: 'ghp_catnip',
      }),
    );
    expect(await screen.findByText('Token saved.')).toBeInTheDocument();
    expect(within(form).getByLabelText('New token')).toHaveValue('');
    expect(screen.getByText(/A token is set since/)).toBeInTheDocument();
  });

  it('removes a token', async () => {
    const fetch = serve(true);
    renderAt('/settings?tab=external-services', fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'GitHub' }));
    await user.click(await screen.findByRole('button', { name: 'Remove the token' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PUT')?.body).toEqual({ token: null }),
    );
    expect(await screen.findByText('No token is set.')).toBeInTheDocument();
  });
});

describe('the rate-limit notification', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await activateLocale('en');
  });

  it('names the printer database instead of a printer and says how a token helps', async () => {
    renderAt('/notifications', serve());
    expect(await screen.findByText('Printer database')).toBeInTheDocument();
    expect(
      screen.getByText(
        'GitHub limited the printer database import. A GitHub token in Farm settings raises the limit.',
      ),
    ).toBeInTheDocument();
  });

  it('sends someone who cannot open Farm settings to a person who can', async () => {
    renderAt('/notifications', serve(false, 'en', me()));
    expect(
      await screen.findByText(
        'GitHub limited the printer database import. A GitHub token raises the limit; someone who manages the farm settings can add one.',
      ),
    ).toBeInTheDocument();
  });

  it('reads in Ukrainian', async () => {
    await activateLocale('uk');
    renderAt('/notifications', serve(false, 'uk'));
    expect(await screen.findByText('База принтерів')).toBeInTheDocument();
  });
});
