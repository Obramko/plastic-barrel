import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch } from '../test/fixtures.ts';
import { App } from './App.tsx';

const INVALID = { code: 'invalid_reset_link', error: 'The link is wrong, was used or ran out' };

/** A farm where nobody is signed in and only the link with `good` works. */
function farm() {
  let used = false;
  return fakeFetch((_method, path, body) => {
    if (path === '/api/auth/me') return { status: 401, body: { error: 'Authentication required' } };
    if (path === '/api/auth/providers') return { status: 200, body: { google: false } };
    const good = (body as { token?: string } | undefined)?.token === 'good' && !used;
    if (path === '/api/auth/password-reset/check') {
      return good
        ? { status: 200, body: { username: 'mina', expiresAt: '2026-10-26T04:00:00Z' } }
        : { status: 400, body: INVALID };
    }
    if (path === '/api/auth/password-reset') {
      used = true;
      return good ? { status: 204 } : { status: 400, body: INVALID };
    }
    return { status: 404 };
  });
}

function open(at: string) {
  const fetch = farm();
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App fetch={fetch} history={history} />);
  return { fetch, history };
}

describe('the page of a reset link', () => {
  it('sets the new password and leads to the sign-in page', async () => {
    const { fetch, history } = open('/reset-password#good');
    const user = userEvent.setup();
    const first = await screen.findByLabelText('New password');
    expect(screen.getByText('mina')).toBeVisible();
    await user.type(first, 'soft-paws');
    await user.type(screen.getByLabelText('Repeat the new password'), 'soft-claws');
    await user.click(screen.getByRole('button', { name: 'Save the new password' }));
    expect(await screen.findByText('The new passwords do not match.')).toBeVisible();

    await user.clear(screen.getByLabelText('Repeat the new password'));
    await user.type(screen.getByLabelText('Repeat the new password'), 'soft-paws');
    await user.click(screen.getByRole('button', { name: 'Save the new password' }));
    await user.click(await screen.findByRole('button', { name: 'Go to sign-in' }));
    expect(await screen.findByLabelText('Username')).toBeVisible();
    expect(history.location.href).toBe('/');
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/auth/password-reset',
      body: { token: 'good', newPassword: 'soft-paws' },
    });
  });

  it('says so when the link was used or is cut short', async () => {
    open('/reset-password#old');
    expect(await screen.findByRole('alert')).toHaveTextContent('This link no longer works');
    expect(screen.queryByLabelText('New password')).toBeNull();
  });

  it('asks the server nothing without a token', async () => {
    const { fetch } = open('/reset-password');
    expect(await screen.findByRole('alert')).toHaveTextContent('This link is incomplete.');
    expect(fetch.calls.some((call) => call.path.includes('password-reset'))).toBe(false);
  });
});
