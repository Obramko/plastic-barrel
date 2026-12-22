import { BUILTIN_ROLES, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me } from '../../test/fixtures.ts';
import { PERMISSIONS } from './permissions.ts';

// Every test renders the whole page, whose matrix holds about 200 checkboxes. In happy-dom a test
// takes 1 to 4 s on an idle machine and up to ten times that while every worker is busy.
vi.setConfig({ testTimeout: 30_000 });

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
  labels: { en?: string; uk?: string };
  permissions: string[];
  isAdmin: boolean;
  builtin: boolean;
  userCount: number;
  kioskCount: number;
}

function role(overrides: Partial<Role> & { name: string }): Role {
  return {
    labels: {},
    permissions: [],
    isAdmin: false,
    builtin: false,
    userCount: 0,
    kioskCount: 0,
    ...overrides,
  };
}

/** `more` adds users who hold only `camera_watchers`; `extraRoles` adds roles to the list. */
function serve(user: Me, more: string[] = [], extraRoles: Role[] = []) {
  let users: (Pick<Me, 'id' | 'username' | 'roles' | 'permissions'> & {
    createdAt: string;
    blockedAt?: string | null;
  })[] = [
    { ...admin, createdAt: '2026-10-20T10:00:00.000Z' },
    {
      id: '00000000-0000-4000-8000-0000000000bb',
      username: 'tiger',
      roles: ['operator'],
      permissions: ['printers.operate', 'printers.view'],
      createdAt: '2026-10-21T10:00:00.000Z',
    },
    ...(
      [
        ['mina', ['camera_watchers']],
        ['socks', ['camera_watchers']],
        ['luna', ['camera_watchers', 'viewer']],
        ...more.map((username) => [username, ['camera_watchers']]),
      ] as [string, string[]][]
    ).map(([username, given], index) => ({
      id: `00000000-0000-4000-8000-0000000001${index}0`,
      username,
      roles: given,
      permissions: ['printers.view'],
      createdAt: '2026-10-22T10:00:00.000Z',
    })),
  ];
  let roles: Role[] = [
    role({ name: 'admin', permissions: ALL, builtin: true, isAdmin: true }),
    role({
      name: 'manager',
      permissions: ['orders.manage', 'printers.operate', 'printers.view'],
      builtin: true,
    }),
    role({ name: 'operator', permissions: ['printers.operate', 'printers.view'], builtin: true }),
    role({ name: 'viewer', permissions: ['printers.view'], builtin: true }),
    role({
      name: 'dispatcher',
      permissions: ['prints.dispatch', 'printers.operate', 'printers.view'],
      builtin: true,
    }),
    role({
      name: 'kiosk',
      permissions: ['notifications.view', 'printers.operate', 'printers.view'],
      builtin: true,
    }),
    role({ name: 'camera_watchers', permissions: ['printers.view'], userCount: 3, kioskCount: 1 }),
    ...extraRoles,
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
    if (method === 'POST' && path.endsWith('/password-reset')) {
      const link = '/reset-password#pb_once';
      return {
        status: 201,
        body: {
          path: link,
          url: `https://farm.catfarm.example${link}`,
          expiresAt: clock.now().toISOString(),
        },
      };
    }
    const block = path.match(/^\/api\/users\/([^/]+)\/(block|unblock|access)$/);
    if (block !== null) {
      const target = users.find((item) => item.id === block[1]);
      if (block[2] === 'access') {
        return {
          status: 200,
          body: {
            tokens: ['night bot'],
            groupChats: [{ channel: 'telegram', title: 'Laser mouse room' }],
          },
        };
      }
      const blockedAt = block[2] === 'block' ? clock.now().toISOString() : null;
      users = users.map((item) => (item === target ? { ...item, blockedAt } : item));
      return { status: 200, body: { ...target, blockedAt } };
    }
    if (path === '/api/permissions') {
      return {
        status: 200,
        body: [...PERMISSIONS, 'settings.manage', 'clearing.hold'].map((name) => ({
          name,
          labels: {},
          hints: {},
        })),
      };
    }
    if (path === '/api/roles' && method === 'GET') return { status: 200, body: roles };
    if (method === 'POST' && path === '/api/roles') {
      const given = body as Pick<Role, 'name' | 'labels'> & Partial<Pick<Role, 'permissions'>>;
      if (roles.some((item) => item.name === given.name)) {
        return { status: 400, body: { error: 'Taken', code: 'name_taken' } };
      }
      const created = role({ ...given });
      roles = [...roles, created];
      return { status: 201, body: created };
    }
    if (method === 'PUT' && path.startsWith('/api/roles/')) {
      const name = path.slice('/api/roles/'.length);
      const current = roles.find((item) => item.name === name);
      if (current === undefined) {
        return { status: 404, body: { error: 'No such role', code: 'role_not_found' } };
      }
      const updated = { ...current, ...(body as Partial<Pick<Role, 'labels' | 'permissions'>>) };
      roles = roles.map((r) => (r === current ? updated : r));
      return { status: 200, body: updated };
    }
    if (method === 'DELETE' && path.startsWith('/api/roles/')) {
      const name = path.slice('/api/roles/'.length);
      roles = roles.filter((item) => item.name !== name);
      return { status: 204 };
    }
    if (method === 'POST' && path.startsWith('/api/roles/') && path.endsWith('/restore')) {
      const name = path.slice('/api/roles/'.length, -'/restore'.length);
      const def = BUILTIN_ROLES.find((item) => item.name === name);
      if (def === undefined) return { status: 404, body: { error: 'Not a built-in role' } };
      const current = roles.find((item) => item.name === name);
      const restored = {
        ...(current ?? role({ name, builtin: true })),
        labels: {},
        permissions: [...def.permissions],
      };
      roles =
        current === undefined
          ? [...roles, restored]
          : roles.map((r) => (r === current ? restored : r));
      return { status: 200, body: restored };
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
    await user.click(within(dialog).getByRole('checkbox', { name: 'Admin admin' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Operator operator' }));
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

  it('renames a user and sends only the name', async () => {
    const fetch = serve(admin);
    renderAccess(fetch);
    const user = userEvent.setup();

    const users = await screen.findByRole('region', { name: 'Users' });
    await user.click(await within(users).findByRole('button', { name: 'Edit whiskers' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit whiskers' });
    const name = within(dialog).getByLabelText('Username');
    expect(name).toHaveValue('whiskers');
    await user.clear(name);
    await user.type(name, 'mittens');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/users/${admin.id}`,
        body: { username: 'mittens' },
      }),
    );
  });

  it('blocks a user after naming what stops with them, and unblocks without asking', async () => {
    const fetch = serve(admin);
    renderAccess(fetch);
    const user = userEvent.setup();

    const users = await screen.findByRole('region', { name: 'Users' });
    const row = (await within(users).findByText('tiger')).closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Actions for tiger' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Block' }));
    const dialog = await screen.findByRole('dialog', { name: 'Block tiger?' });
    expect(await within(dialog).findByText('night bot')).toBeVisible();
    expect(within(dialog).getByText('Laser mouse room')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Block user' }));
    expect(await within(row).findByText('Blocked')).toBeVisible();

    await user.click(within(row).getByRole('button', { name: 'Actions for tiger' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Unblock' }));
    await waitFor(() => expect(within(row).queryByText('Blocked')).toBeNull());
  });

  it('makes a password link for a user and shows it once', async () => {
    const fetch = serve(admin);
    renderAccess(fetch);
    const user = userEvent.setup();
    const users = await screen.findByRole('region', { name: 'Users' });
    await user.click(await within(users).findByRole('button', { name: 'Actions for tiger' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Password link' }));
    const dialog = await screen.findByRole('dialog', { name: 'Password link for tiger' });
    expect(fetch.calls.some((call) => call.path.endsWith('/password-reset'))).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Make a link' }));
    expect(
      await within(dialog).findByText('https://farm.catfarm.example/reset-password#pb_once'),
    ).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByText(/pb_once/)).toBeNull());
  });

  it('offers nobody to block or delete themselves', async () => {
    renderAccess(serve(admin));
    const users = await screen.findByRole('region', { name: 'Users' });
    expect(await within(users).findByRole('button', { name: 'Edit whiskers' })).toBeVisible();
    expect(within(users).queryByRole('button', { name: 'Actions for whiskers' })).toBeNull();
  });

  it('adds a user with a role', async () => {
    const fetch = serve(admin);
    renderAccess(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Add user' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add user' });
    await user.type(within(dialog).getByLabelText('Username'), 'socks');
    await user.type(within(dialog).getByLabelText('Password'), 'catnip-catnip');
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Viewer viewer' }));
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

  it('the user form offers the roles from the server, including camera_watchers, and not a fixed list', async () => {
    const fetch = serve(admin);
    renderAccess(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Add user' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add user' });

    const offered = await within(dialog).findAllByRole('checkbox');
    expect(offered.map((box) => box.closest('label')?.textContent)).toEqual([
      'Admin admin',
      'Manager manager',
      'Operator operator',
      'Dispatcher dispatcher',
      'Viewer viewer',
      'Kiosk kiosk',
      'camera_watchers',
    ]);
  });

  describe('the roles in the user form', () => {
    /** Lets `answer` replace the reply to `GET /api/roles`; `forward` gives the real one. */
    function withRoles(
      server: ReturnType<typeof serve>,
      answer: (forward: () => Promise<Response>) => Promise<Response> | undefined,
    ) {
      return Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.method === 'GET' && new URL(request.url).pathname === '/api/roles') {
            const early = answer(() => server(request));
            if (early !== undefined) return early;
          }
          return server(request);
        },
        { calls: server.calls },
      );
    }

    it('says the roles are loading and keeps Add user disabled until they are there', async () => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      renderAccess(withRoles(serve(admin), (forward) => gate.then(forward)));
      const user = userEvent.setup();

      await user.click(await screen.findByRole('button', { name: 'Add user' }));
      const dialog = await screen.findByRole('dialog', { name: 'Add user' });

      expect(within(dialog).getByText('Loading the roles…')).toBeVisible();
      expect(within(dialog).getByRole('button', { name: 'Add user' })).toBeDisabled();

      release();
      expect(await within(dialog).findByRole('checkbox', { name: 'Viewer viewer' })).toBeVisible();
      expect(within(dialog).queryByText('Loading the roles…')).toBeNull();
      expect(within(dialog).getByRole('button', { name: 'Add user' })).toBeEnabled();
    });

    it('says the roles failed to load and tries again on request', async () => {
      let failing = true;
      const server = serve(admin);
      const fetch = withRoles(server, () =>
        failing ? Promise.resolve(new Response('{}', { status: 403 })) : undefined,
      );
      renderAccess(fetch);
      const user = userEvent.setup();

      await user.click(await screen.findByRole('button', { name: 'Add user' }));
      const dialog = await screen.findByRole('dialog', { name: 'Add user' });

      expect(await within(dialog).findByText('Could not load the roles.')).toBeVisible();
      expect(within(dialog).getByRole('button', { name: 'Add user' })).toBeDisabled();

      failing = false;
      await user.click(within(dialog).getByRole('button', { name: 'Try again' }));

      expect(await within(dialog).findByRole('checkbox', { name: 'Viewer viewer' })).toBeVisible();
      expect(within(dialog).queryByText('Could not load the roles.')).toBeNull();
      expect(within(dialog).getByRole('button', { name: 'Add user' })).toBeEnabled();
    });

    it('still saves a new password for an existing user while the roles failed', async () => {
      const server = serve(admin);
      const fetch = withRoles(server, () => Promise.resolve(new Response('{}', { status: 403 })));
      renderAccess(fetch);
      const user = userEvent.setup();

      const users = await screen.findByRole('region', { name: 'Users' });
      await user.click(await within(users).findByRole('button', { name: 'Edit tiger' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit tiger' });
      expect(await within(dialog).findByText('Could not load the roles.')).toBeVisible();

      await user.type(within(dialog).getByLabelText('New password'), 'catnip-catnip');
      const save = within(dialog).getByRole('button', { name: 'Save' });
      expect(save).toBeEnabled();
      await user.click(save);

      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PATCH',
          path: '/api/users/00000000-0000-4000-8000-0000000000bb',
          body: { password: 'catnip-catnip' },
        }),
      );
    });
  });

  it('offers the roles to someone who manages users but not roles', async () => {
    const fetch = serve(me({ roles: ['keeper'], permissions: ['users.manage'] }));
    renderAccess(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Add user' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add user' });

    expect(await within(dialog).findByRole('checkbox', { name: 'camera_watchers' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Roles and permissions' })).toBeNull();
  });

  it('changes a role from the permission matrix', async () => {
    const fetch = serve(admin);
    renderAccess(fetch);
    const user = userEvent.setup();

    const box = await screen.findByRole('checkbox', { name: 'Operator: Manage printers' });
    await user.click(box);

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/roles/operator',
        body: { permissions: ['printers.manage', 'printers.operate', 'printers.view'] },
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Operator: Manage printers' })).toBeChecked(),
    );
  });

  it('the roles page lists Hear of free printers and failures at any hour', async () => {
    renderAccess(serve(admin));
    expect(
      await screen.findByRole('checkbox', {
        name: 'Dispatcher: Hear of free printers and failures at any hour',
      }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', {
        name: 'Operator: Hear of free printers and failures at any hour',
      }),
    ).not.toBeChecked();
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

    await user.click(await screen.findByRole('checkbox', { name: 'Operator: Manage printers' }));
    await user.click(screen.getByRole('checkbox', { name: 'Operator: Own access tokens' }));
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
      expect(screen.getByRole('checkbox', { name: 'Operator: Own access tokens' })).toBeChecked(),
    );
    expect(screen.getByRole('checkbox', { name: 'Operator: Manage printers' })).toBeChecked();
  });

  it('says in Ukrainian what notifications.manage allows', async () => {
    activateLocale('uk');
    renderAccess(serve(admin));

    expect(
      await screen.findByRole('rowheader', { name: /notifications\.manage/ }),
    ).toHaveTextContent('notifications.manage (видалення всіх сповіщень)');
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
  describe('the roles table', () => {
    it('shows the label and the machine name in a column header', async () => {
      renderAccess(serve(admin));

      const header = await screen.findByRole('columnheader', { name: /Operator/ });
      expect(within(header).getByText('Operator')).toBeVisible();
      expect(within(header).getByText('operator')).toBeVisible();
      expect(screen.getByRole('columnheader', { name: /camera_watchers/ })).toBeVisible();
    });

    it('puts the permissions in groups, each under its heading', async () => {
      renderAccess(serve(admin));

      await screen.findByRole('rowheader', { name: /Manage printers/ });
      const groups = screen
        .getAllByRole('rowgroup')
        .filter((group) => group.tagName === 'TBODY' && group.hasAttribute('aria-label'));
      expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
        'Printers',
        'Files and prints',
        'Production',
        'People and notifications',
        'Lights, power and places',
        'Farm and access',
      ]);
      const production = screen.getByRole('rowgroup', { name: 'Production' });
      expect(within(production).getByRole('rowheader', { name: /^Manage orders/ })).toBeVisible();
      expect(
        within(production).getByRole('rowheader', { name: /Add rows to queues/ }),
      ).toBeVisible();
      expect(within(production).getByText('queues.rows')).toBeVisible();
      expect(
        within(screen.getByRole('rowgroup', { name: 'Farm and access' })).getByRole('rowheader', {
          name: /Manage roles/,
        }),
      ).toBeVisible();
    });

    it('puts a permission the web app does not know under Other', async () => {
      renderAccess(serve(admin, [], [role({ name: 'helpers', permissions: ['printers.dance'] })]));

      const other = await screen.findByRole('rowgroup', { name: 'Other' });
      expect(within(other).getByRole('rowheader', { name: /printers\.dance/ })).toBeVisible();
    });

    it('shows a permission by its label and its machine name', async () => {
      renderAccess(serve(admin));

      const row = await screen.findByRole('rowheader', { name: /Manage printers/ });
      expect(within(row).getByText('printers.manage')).toBeVisible();
    });

    it('has no checkboxes in the admin column', async () => {
      renderAccess(serve(admin));

      expect((await screen.findAllByText('Holds every permission'))[0]).toBeVisible();
      expect(screen.queryAllByRole('checkbox', { name: /^Admin:/ })).toEqual([]);
      expect(screen.getByRole('checkbox', { name: 'Viewer: View printers' })).toBeEnabled();
    });

    it('ticks and locks a view that a held permission includes', async () => {
      const keepers = role({ name: 'wand_keepers', permissions: ['orders.manage'] });
      renderAccess(serve(admin, [], [keepers]));

      const included = await screen.findByRole('checkbox', {
        name: 'wand_keepers: View orders, included in Manage orders',
      });
      expect(included).toBeChecked();
      expect(included).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: 'Viewer: View orders' })).toBeEnabled();
      expect(screen.getByRole('checkbox', { name: 'Viewer: View orders' })).not.toBeChecked();
    });

    it('marks a permission the farm no longer knows, and only lets its ticks be removed', async () => {
      const fetch = serve(
        admin,
        [],
        [role({ name: 'helpers', permissions: ['printers.view', 'printers.dance'] })],
      );
      renderAccess(fetch);
      const user = userEvent.setup();

      const row = await screen.findByRole('rowheader', { name: /printers\.dance/ });
      expect(await within(row).findByText('This permission no longer exists')).toBeVisible();
      expect(within(row).getByText('printers.dance')).toHaveClass('mono');
      expect(
        within(screen.getByRole('rowheader', { name: /Manage printers/ })).queryByText(
          'This permission no longer exists',
        ),
      ).toBeNull();
      expect(screen.getByRole('checkbox', { name: 'Viewer: printers.dance' })).toBeDisabled();
      expect(
        screen.getByRole('checkbox', { name: 'camera_watchers: printers.dance' }),
      ).toBeDisabled();

      await user.click(screen.getByRole('checkbox', { name: 'helpers: printers.dance' }));

      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: '/api/roles/helpers',
          body: { permissions: ['printers.view'] },
        }),
      );
      // With no role holding it any more, the row is gone.
      await waitFor(() =>
        expect(screen.queryByRole('rowheader', { name: /printers\.dance/ })).toBeNull(),
      );
    });

    it('sends only the permissions when a permission is ticked', async () => {
      const fetch = serve(admin);
      renderAccess(fetch);
      const user = userEvent.setup();

      await user.click(await screen.findByRole('checkbox', { name: 'Viewer: View notifications' }));

      await waitFor(() =>
        expect(fetch.calls.filter((call) => call.method === 'PUT')).toEqual([
          {
            method: 'PUT',
            path: '/api/roles/viewer',
            body: { permissions: ['notifications.view', 'printers.view'] },
          },
        ]),
      );
    });
  });

  describe('the role dialog', () => {
    async function openAdd(user: ReturnType<typeof userEvent.setup>) {
      await user.click(await screen.findByRole('button', { name: 'Add role' }));
      return screen.findByRole('dialog', { name: 'Add role' });
    }

    async function openEdit(user: ReturnType<typeof userEvent.setup>, label: string) {
      await user.click(await screen.findByRole('button', { name: `Actions for ${label}` }));
      await user.click(await screen.findByRole('menuitem', { name: 'Edit labels' }));
      return screen.findByRole('dialog', { name: `Edit ${label}` });
    }

    it('makes the machine name follow the label until it is edited by hand', async () => {
      renderAccess(serve(admin));
      const user = userEvent.setup();

      const dialog = await openAdd(user);
      const machine = within(dialog).getByRole('textbox', { name: /Machine name/ });
      const english = within(dialog).getByRole('textbox', { name: /English/ });
      await user.type(english, 'Cat toys');
      expect(machine).toHaveValue('cat_toys');

      await user.type(within(dialog).getByRole('textbox', { name: /Українська/ }), 'Іграшки');
      expect(machine).toHaveValue('cat_toys');

      await user.clear(machine);
      await user.type(machine, 'toys');
      await user.type(english, ' and more');
      expect(machine).toHaveValue('toys');
    });

    it('follows the first filled label in the order of the languages', async () => {
      renderAccess(serve(admin));
      const user = userEvent.setup();

      const dialog = await openAdd(user);
      const machine = within(dialog).getByRole('textbox', { name: /Machine name/ });
      await user.type(within(dialog).getByRole('textbox', { name: /Українська/ }), 'Кошенята');
      expect(machine).toHaveValue('kosheniata');

      await user.type(within(dialog).getByRole('textbox', { name: /English/ }), 'Kittens');
      expect(machine).toHaveValue('kittens');
    });

    it('locks the machine name after the first save and shows it as text when editing', async () => {
      const fetch = serve(admin);
      renderAccess(fetch);
      const user = userEvent.setup();

      const dialog = await openAdd(user);
      await user.type(within(dialog).getByRole('textbox', { name: /English/ }), 'Cat toys');
      await user.click(within(dialog).getByRole('button', { name: 'Add role' }));

      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'POST',
          path: '/api/roles',
          body: { name: 'cat_toys', labels: { en: 'Cat toys' } },
        }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      const edit = await openEdit(user, 'Cat toys');
      expect(within(edit).queryByRole('textbox', { name: /Machine name/ })).toBeNull();
      expect(within(edit).getByText('cat_toys')).toBeVisible();
      expect(within(edit).getByRole('textbox', { name: /English/ })).toHaveValue('Cat toys');
    });

    it('cannot save a new role without a label', async () => {
      const fetch = serve(admin);
      renderAccess(fetch);
      const user = userEvent.setup();

      const dialog = await openAdd(user);
      await user.click(within(dialog).getByRole('button', { name: 'Add role' }));

      expect(await within(dialog).findByText('Add a name in at least one language.')).toBeVisible();
      expect(fetch.calls.filter((call) => call.method === 'PUT')).toEqual([]);
    });

    it('refuses a taken machine name before saving', async () => {
      const fetch = serve(admin);
      renderAccess(fetch);
      const user = userEvent.setup();

      const dialog = await openAdd(user);
      await user.type(within(dialog).getByRole('textbox', { name: /English/ }), 'Camera watchers');

      expect(await within(dialog).findByText('This machine name is already taken.')).toBeVisible();
      const save = within(dialog).getByRole('button', { name: 'Add role' });
      expect(save).toBeDisabled();
      expect(fetch.calls.filter((call) => call.method === 'PUT')).toEqual([]);
    });

    it('refuses a machine name in the wrong shape', async () => {
      renderAccess(serve(admin));
      const user = userEvent.setup();

      const dialog = await openAdd(user);
      await user.type(within(dialog).getByRole('textbox', { name: /English/ }), 'Cat toys');
      const machine = within(dialog).getByRole('textbox', { name: /Machine name/ });
      await user.clear(machine);
      await user.type(machine, 'Cat toys!');

      expect(await within(dialog).findByText(/Start with a letter/)).toBeVisible();
      expect(within(dialog).getByRole('button', { name: 'Add role' })).toBeDisabled();
    });

    it('saves a built-in role with empty labels and returns it to the default name', async () => {
      const fetch = serve(admin);
      renderAccess(fetch);
      const user = userEvent.setup();

      let dialog = await openEdit(user, 'Operator');
      const english = within(dialog).getByRole('textbox', { name: /English/ });
      expect(english).toHaveAttribute('placeholder', 'Operator');
      await user.type(english, 'Chief');
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(await screen.findByRole('button', { name: 'Actions for Chief' })).toBeVisible();

      dialog = await openEdit(user, 'Chief');
      await user.clear(within(dialog).getByRole('textbox', { name: /English/ }));
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(fetch.calls.filter((call) => call.method === 'PUT').at(-1)).toEqual({
          method: 'PUT',
          path: '/api/roles/operator',
          body: { labels: {} },
        }),
      );
      expect(await screen.findByRole('button', { name: 'Actions for Operator' })).toBeVisible();
    });
  });

  describe('taking your own access away', () => {
    const keepers = role({
      name: 'keepers',
      permissions: ['printers.view', 'roles.manage', 'users.manage'],
      userCount: 1,
    });
    const keeper = me({
      id: '00000000-0000-4000-8000-0000000000cc',
      username: 'mina',
      roles: ['keepers'],
      permissions: ['printers.view', 'roles.manage', 'users.manage'],
    });

    it('asks first when you untick roles.manage on your only role, and saves after you confirm', async () => {
      const fetch = serve(keeper, [], [keepers]);
      renderAccess(fetch);
      const user = userEvent.setup();

      await user.click(await screen.findByRole('checkbox', { name: 'keepers: Manage roles' }));

      const dialog = await screen.findByRole('dialog', { name: /Manage roles/ });
      expect(
        within(dialog).getByText(/so you will no longer be able to change roles/),
      ).toBeVisible();
      expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
      await user.click(within(dialog).getByRole('button', { name: 'Remove permission' }));

      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: '/api/roles/keepers',
          body: { permissions: ['printers.view', 'users.manage'] },
        }),
      );
    });

    it('sends nothing when you cancel', async () => {
      const fetch = serve(keeper, [], [keepers]);
      renderAccess(fetch);
      const user = userEvent.setup();

      await user.click(await screen.findByRole('checkbox', { name: 'keepers: Manage users' }));
      const dialog = await screen.findByRole('dialog', { name: /Manage users/ });
      expect(
        within(dialog).getByText(/so you will no longer be able to manage users/),
      ).toBeVisible();
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
      expect(screen.getByRole('checkbox', { name: 'keepers: Manage users' })).toBeChecked();
    });

    it('saves at once on a role you do not hold', async () => {
      const fetch = serve(
        keeper,
        [],
        [keepers, role({ name: 'helpers', permissions: ['roles.manage'] })],
      );
      renderAccess(fetch);
      const user = userEvent.setup();

      await user.click(await screen.findByRole('checkbox', { name: 'helpers: Manage roles' }));

      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'PUT',
          path: '/api/roles/helpers',
          body: { permissions: [] },
        }),
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('saves at once when another role of yours still gives the permission', async () => {
      const both = me({ ...keeper, roles: ['keepers', 'helpers'] });
      const fetch = serve(
        both,
        [],
        [keepers, role({ name: 'helpers', permissions: ['roles.manage'] })],
      );
      renderAccess(fetch);
      const user = userEvent.setup();

      await user.click(await screen.findByRole('checkbox', { name: 'keepers: Manage roles' }));

      await waitFor(() =>
        expect(
          fetch.calls.some((call) => call.method === 'PUT' && call.path === '/api/roles/keepers'),
        ).toBe(true),
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('says in the delete dialog that deleting your only role takes your own access', async () => {
      renderAccess(serve(keeper, [], [keepers]));
      const user = userEvent.setup();

      await user.click(await screen.findByRole('button', { name: 'Actions for keepers' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));

      const dialog = await screen.findByRole('dialog', { name: 'Delete role keepers?' });
      expect(
        within(dialog).getByText(/This is your only role, so you will lose access yourself/),
      ).toBeVisible();
    });

    it('does not say so when the role is not your only one', async () => {
      renderAccess(serve(keeper, [], [keepers]));
      const user = userEvent.setup();

      await user.click(await screen.findByRole('button', { name: 'Actions for camera_watchers' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));

      const dialog = await screen.findByRole('dialog', { name: 'Delete role camera_watchers?' });
      expect(within(dialog).queryByText(/lose access yourself/)).toBeNull();
    });
  });

  describe('deleting and restoring', () => {
    async function openMenuItem(
      user: ReturnType<typeof userEvent.setup>,
      label: string,
      item: string,
    ) {
      await user.click(await screen.findByRole('button', { name: `Actions for ${label}` }));
      await user.click(await screen.findByRole('menuitem', { name: item }));
    }

    it('counts users and kiosks in the delete dialog', async () => {
      renderAccess(serve(admin));
      const user = userEvent.setup();

      await openMenuItem(user, 'camera_watchers', 'Delete');

      const dialog = await screen.findByRole('dialog', { name: 'Delete role camera_watchers?' });
      expect(within(dialog).getByText('3 users and 1 kiosk have this role.')).toBeVisible();
      expect(within(dialog).getByRole('button', { name: 'Delete role' })).toBeVisible();
    });

    it('leaves out the kiosks when there are none and the whole count when nobody holds the role', async () => {
      renderAccess(serve(admin));
      const user = userEvent.setup();

      await openMenuItem(user, 'Viewer', 'Delete');
      let dialog = await screen.findByRole('dialog', { name: 'Delete role Viewer?' });
      expect(within(dialog).queryByText(/kiosk/)).toBeNull();
      expect(within(dialog).queryByText(/have this role|has this role/)).toBeNull();
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      await openMenuItem(user, 'Operator', 'Delete');
      dialog = await screen.findByRole('dialog', { name: 'Delete role Operator?' });
      expect(within(dialog).queryByText(/this role\./)).toBeNull();
    });

    it('names who is left without a role when the viewer may see users', async () => {
      renderAccess(serve(admin));
      const user = userEvent.setup();

      await openMenuItem(user, 'camera_watchers', 'Delete');

      const dialog = await screen.findByRole('dialog', { name: 'Delete role camera_watchers?' });
      expect(
        await within(dialog).findByText(
          'mina and socks will be left without a role and will see nothing until someone gives them another.',
        ),
      ).toBeVisible();
    });

    it('counts in Ukrainian with the right plural forms', async () => {
      activateLocale('uk');
      renderAccess(serve(admin));
      const user = userEvent.setup();

      await user.click(await screen.findByRole('button', { name: 'Дії для camera_watchers' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Видалити' }));

      const dialog = await screen.findByRole('dialog', { name: 'Видалити роль camera_watchers?' });
      expect(within(dialog).getByText('3 користувачі і 1 кіоск мають цю роль.')).toBeVisible();
      expect(
        await within(dialog).findByText(/^mina і socks залишаться без ролі й нічого не бачитимуть/),
      ).toBeVisible();
    });

    it('uses the plural verb in Ukrainian for 21 people', async () => {
      activateLocale('uk');
      const kittens = Array.from({ length: 19 }, (_, i) => `kitten${i + 1}`);
      renderAccess(serve(admin, kittens));
      const user = userEvent.setup();

      await user.click(await screen.findByRole('button', { name: 'Дії для camera_watchers' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Видалити' }));

      const dialog = await screen.findByRole('dialog', { name: 'Видалити роль camera_watchers?' });
      expect(
        await within(dialog).findByText(/залишаться без ролі й нічого не бачитимуть/),
      ).toBeVisible();
    });

    it('waits for the list of people before it lets the role go', async () => {
      const server = serve(admin);
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slow = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = input instanceof Request ? input.url : String(input);
          if (new URL(url, 'http://localhost').pathname === '/api/users') await gate;
          return server(input, init);
        },
        { calls: server.calls },
      );
      renderAccess(slow);
      const user = userEvent.setup();

      await openMenuItem(user, 'camera_watchers', 'Delete');
      const dialog = await screen.findByRole('dialog', { name: 'Delete role camera_watchers?' });
      expect(within(dialog).getByRole('button', { name: 'Delete role' })).toBeDisabled();
      expect(within(dialog).getByText('Checking who holds this role…')).toBeVisible();

      release();
      expect(await within(dialog).findByText(/^mina and socks will be left/)).toBeVisible();
      expect(within(dialog).getByRole('button', { name: 'Delete role' })).toBeEnabled();
    });

    it('says nothing about people to a viewer without users.manage', async () => {
      const fetch = serve(me({ roles: ['keeper'], permissions: ['roles.manage'] }));
      renderAccess(fetch);
      const user = userEvent.setup();

      await openMenuItem(user, 'camera_watchers', 'Delete');

      const dialog = await screen.findByRole('dialog', { name: 'Delete role camera_watchers?' });
      expect(within(dialog).getByText('3 users and 1 kiosk have this role.')).toBeVisible();
      expect(within(dialog).queryByText(/left without a role/)).toBeNull();
      expect(fetch.calls.some((call) => call.path === '/api/users')).toBe(false);
    });

    it('removes the column of a deleted built-in role and lists it under Deleted built-in roles', async () => {
      const fetch = serve(admin);
      renderAccess(fetch);
      const user = userEvent.setup();

      expect(screen.queryByRole('region', { name: 'Deleted built-in roles' })).toBeNull();
      await openMenuItem(user, 'Viewer', 'Delete');
      const dialog = await screen.findByRole('dialog', { name: 'Delete role Viewer?' });
      await user.click(within(dialog).getByRole('button', { name: 'Delete role' }));

      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'DELETE',
          path: '/api/roles/viewer',
          body: undefined,
        }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('checkbox', { name: 'Viewer: View printers' })).toBeNull(),
      );
      const block = await screen.findByRole('region', { name: 'Deleted built-in roles' });
      expect(within(block).getByText('Viewer')).toBeVisible();
      expect(within(block).getByRole('button', { name: 'Restore Viewer' })).toBeVisible();
      expect(within(block).queryByText('Admin')).toBeNull();
    });

    it('restores a deleted role with its default ticks and nobody holding it', async () => {
      const fetch = serve(admin);
      renderAccess(fetch);
      const user = userEvent.setup();

      await openMenuItem(user, 'Viewer', 'Delete');
      await user.click(
        within(await screen.findByRole('dialog', { name: 'Delete role Viewer?' })).getByRole(
          'button',
          { name: 'Delete role' },
        ),
      );
      await user.click(await screen.findByRole('button', { name: 'Restore Viewer' }));

      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'POST',
          path: '/api/roles/viewer/restore',
          body: undefined,
        }),
      );
      expect(await screen.findByRole('checkbox', { name: 'Viewer: View printers' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Viewer: View notifications' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Viewer: Manage printers' })).not.toBeChecked();
      await waitFor(() =>
        expect(screen.queryByRole('region', { name: 'Deleted built-in roles' })).toBeNull(),
      );
      await openMenuItem(user, 'Viewer', 'Delete');
      const dialog = await screen.findByRole('dialog', { name: 'Delete role Viewer?' });
      expect(within(dialog).queryByText(/this role\./)).toBeNull();
    });

    it('asks before restoring defaults, then resets the ticks and the labels', async () => {
      const fetch = serve(admin);
      renderAccess(fetch);
      const user = userEvent.setup();

      await openMenuItem(user, 'Operator', 'Edit labels');
      const edit = await screen.findByRole('dialog', { name: 'Edit Operator' });
      await user.type(within(edit).getByRole('textbox', { name: /English/ }), 'Chief');
      await user.click(within(edit).getByRole('button', { name: 'Save' }));
      expect(await screen.findByRole('button', { name: 'Actions for Chief' })).toBeVisible();
      expect(screen.getByRole('checkbox', { name: 'Chief: View notifications' })).not.toBeChecked();

      await openMenuItem(user, 'Chief', 'Restore defaults');
      const ask = await screen.findByRole('dialog', { name: 'Restore defaults for Chief?' });
      expect(within(ask).getByText(/replaces its permissions with the defaults/)).toBeVisible();
      expect(fetch.calls.some((call) => call.path.endsWith('/restore'))).toBe(false);
      await user.click(within(ask).getByRole('button', { name: 'Restore defaults' }));

      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'POST',
          path: '/api/roles/operator/restore',
          body: undefined,
        }),
      );
      expect(await screen.findByRole('button', { name: 'Actions for Operator' })).toBeVisible();
      expect(screen.getByRole('checkbox', { name: 'Operator: View notifications' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Operator: Own access tokens' })).toBeChecked();
    });

    it('offers neither Delete nor Restore defaults for admin', async () => {
      renderAccess(serve(admin));
      const user = userEvent.setup();

      await user.click(await screen.findByRole('button', { name: 'Actions for Admin' }));

      expect(await screen.findByRole('menuitem', { name: 'Edit labels' })).toBeVisible();
      expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Restore defaults' })).toBeNull();
    });
  });
});
