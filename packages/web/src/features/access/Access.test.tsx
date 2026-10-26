import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me } from '../../test/fixtures.ts';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const ALL = [
  'channels.link',
  'notifications.manage',
  'notifications.view',
  'printers.manage',
  'printers.operate',
  'printers.view',
  'roles.manage',
  'tokens.own',
  'users.manage',
];

const admin = me({
  id: '00000000-0000-4000-8000-0000000000aa',
  username: 'whiskers',
  roles: ['admin'],
  permissions: ALL,
});

interface Role {
  name: string;
  permissions: string[];
  builtin: boolean;
}

function serve(user: Me) {
  const users = [
    { ...admin, createdAt: '2026-10-20T10:00:00.000Z' },
    {
      id: '00000000-0000-4000-8000-0000000000bb',
      username: 'tiger',
      roles: ['operator'],
      permissions: ['printers.operate', 'printers.view'],
      createdAt: '2026-10-21T10:00:00.000Z',
    },
  ];
  let roles: Role[] = [
    { name: 'admin', permissions: ALL, builtin: true },
    { name: 'operator', permissions: ['printers.operate', 'printers.view'], builtin: true },
    { name: 'viewer', permissions: ['printers.view'], builtin: true },
  ];
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/users' && method === 'GET') return { status: 200, body: users };
    if (path === '/api/users' && method === 'POST') {
      const { username, roles: given } = body as { username: string; roles: string[] };
      return {
        status: 201,
        body: { id: 'new', username, roles: given, permissions: [], createdAt: clock.now() },
      };
    }
    if (method === 'PATCH' && path === `/api/users/${admin.id}`) {
      const given = (body as { roles?: string[] }).roles;
      if (given !== undefined && !given.includes('admin')) {
        return { status: 400, body: { error: 'Cannot remove the last user with the admin role' } };
      }
      return { status: 200, body: users[0] };
    }
    if (path === '/api/roles' && method === 'GET') return { status: 200, body: roles };
    if (method === 'PUT' && path.startsWith('/api/roles/')) {
      const name = path.slice('/api/roles/'.length);
      const updated = { name, permissions: (body as Role).permissions, builtin: false };
      roles = [...roles.filter((role) => role.name !== name), updated];
      return { status: 200, body: updated };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAccess(fetch: typeof globalThis.fetch) {
  render(
    <App
      fetch={fetch}
      clock={clock}
      history={createMemoryHistory({ initialEntries: ['/access'] })}
    />,
  );
}

describe('access', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the last-admin refusal instead of swallowing it', async () => {
    const fetch = serve(admin);
    renderAccess(fetch);
    const user = userEvent.setup();

    const users = await screen.findByRole('region', { name: 'Users' });
    await user.click(await within(users).findByRole('button', { name: 'Edit whiskers' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit whiskers' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'admin' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'operator' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Cannot remove the last user with the admin role',
    );
    expect(fetch.calls).toContainEqual({
      method: 'PATCH',
      path: `/api/users/${admin.id}`,
      body: { roles: ['operator'] },
    });
    expect(screen.getByRole('dialog', { name: 'Edit whiskers' })).toBeInTheDocument();
  });

  it('adds a user with a role', async () => {
    const fetch = serve(admin);
    renderAccess(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Add user' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add user' });
    await user.type(within(dialog).getByLabelText('Username'), 'socks');
    await user.type(within(dialog).getByLabelText('Password'), 'catnip-catnip');
    await user.click(await within(dialog).findByRole('checkbox', { name: 'viewer' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add user' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/users',
        body: { username: 'socks', password: 'catnip-catnip', roles: ['viewer'] },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('changes a role from the permission matrix', async () => {
    const fetch = serve(admin);
    renderAccess(fetch);
    const user = userEvent.setup();

    const box = await screen.findByRole('checkbox', { name: 'operator: printers.manage' });
    await user.click(box);

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/roles/operator',
        body: { permissions: ['printers.manage', 'printers.operate', 'printers.view'] },
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'operator: printers.manage' })).toBeChecked(),
    );
  });

  it('keeps both of two quick ticks on one role', async () => {
    const server = serve(admin);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The first save is still on its way when the second tick comes.
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.method === 'PUT') await gate;
        return server(request);
      },
      { calls: server.calls },
    );
    renderAccess(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('checkbox', { name: 'operator: printers.manage' }));
    await user.click(screen.getByRole('checkbox', { name: 'operator: tokens.own' }));
    release();

    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.method === 'PUT').at(-1)).toEqual({
        method: 'PUT',
        path: '/api/roles/operator',
        body: {
          permissions: ['printers.manage', 'printers.operate', 'printers.view', 'tokens.own'],
        },
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'operator: tokens.own' })).toBeChecked(),
    );
    expect(screen.getByRole('checkbox', { name: 'operator: printers.manage' })).toBeChecked();
  });

  it('says in Ukrainian what notifications.manage allows', async () => {
    activateLocale('uk');
    renderAccess(serve(admin));

    expect(
      await screen.findByRole('rowheader', { name: /^notifications\.manage/ }),
    ).toHaveTextContent('notifications.manage (видалення всіх сповіщень)');
  });

  it('locks the permissions the admin role must keep', async () => {
    renderAccess(serve(admin));

    const usersManage = await screen.findByRole('checkbox', { name: 'admin: users.manage' });
    expect(usersManage).toBeChecked();
    expect(usersManage).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'admin: roles.manage' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'admin: printers.view' })).toBeEnabled();
  });

  it('shows only roles to someone who manages roles but not users', async () => {
    const fetch = serve(me({ roles: ['keeper'], permissions: ['roles.manage'] }));
    renderAccess(fetch);

    expect(
      await screen.findByRole('region', { name: 'Roles and permissions' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Users' })).toBeNull();
    expect(fetch.calls.some((call) => call.path === '/api/users')).toBe(false);
  });
});
