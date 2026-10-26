import { createMemoryHistory } from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, me } from '../test/fixtures.ts';
import { App } from './App.tsx';

/** The app's event stream; the test sends messages through the last one opened. */
class FakeSocket {
  static last: FakeSocket | null = null;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor() {
    FakeSocket.last = this;
  }

  close() {}

  send(message: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

const ADMIN = me({
  username: 'mittens',
  roles: ['admin'],
  permissions: ['printers.view', 'roles.manage', 'users.manage'],
});
const DEMOTED = me({ username: 'mittens', roles: ['viewer'], permissions: ['printers.view'] });

function serving(answers: { me: () => object; users: () => { status: number; body?: unknown } }) {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: answers.me() };
    if (path === '/api/users') return answers.users();
    if (path === '/api/printers' || path === '/api/places') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not here' } };
  });
}

function accessLinks() {
  return screen.queryAllByRole('link', { name: 'Access' });
}

describe('permissions in the app', () => {
  beforeEach(() => {
    FakeSocket.last = null;
    vi.stubGlobal('WebSocket', FakeSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks who I am again after a 403, so controls I lost disappear', async () => {
    let current = ADMIN;
    const fetch = serving({
      me: () => current,
      users: () => {
        // Someone took the role away a moment ago.
        current = DEMOTED;
        return { status: 403, body: { error: 'Missing permission', code: 'missing_permission' } };
      },
    });
    render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: ['/access'] })} />);
    await waitFor(() => expect(fetch.calls.some((call) => call.path === '/api/users')).toBe(true));
    await waitFor(() => expect(accessLinks()).toEqual([]));
  });

  it('asks who I am again, and refetches, when the stream says my rights changed', async () => {
    let current = DEMOTED;
    const fetch = serving({ me: () => current, users: () => ({ status: 200, body: [] }) });
    render(<App fetch={fetch} history={createMemoryHistory({ initialEntries: ['/'] })} />);
    await screen.findByRole('heading', { name: 'Farm' });
    expect(accessLinks()).toEqual([]);
    const printerFetches = () => fetch.calls.filter((call) => call.path === '/api/printers').length;
    const before = printerFetches();

    current = ADMIN;
    act(() => FakeSocket.last?.send({ type: 'me_changed' }));
    await waitFor(() => expect(accessLinks().length).toBeGreaterThan(0));
    await waitFor(() => expect(printerFetches()).toBeGreaterThan(before));
  });
});
