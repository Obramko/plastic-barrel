import { msg } from '@lingui/core/macro';
import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { activateLocale, i18n } from '../../i18n/i18n.ts';
import { fakeFetch } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { useRoleLabel, useRoles } from './labels.ts';
import { usePermissionLabel } from './permissions.ts';
import type { Role } from './queries.ts';

const clock = new FakeClock(new Date('2026-10-30T10:00:00Z'));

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

function serve(roles: Role[], farmLanguage: 'en' | 'uk' = 'en') {
  return fakeFetch((_method, path) => {
    if (path === '/api/roles') return { status: 200, body: roles };
    if (path === '/api/settings') {
      const farm = { language: farmLanguage };
      return { status: 200, body: { farm, mine: {}, effective: farm } };
    }
    if (path === '/api/permissions') {
      return {
        status: 200,
        body: [
          {
            name: 'feathers.dust',
            labels: { en: 'Dust the feathers', uk: 'Витирати пір’я' },
            hints: {},
          },
        ],
      };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function RoleNames() {
  const label = useRoleLabel();
  const roles = useRoles();
  return (
    <ul>
      {(roles.data ?? []).map((item) => (
        <li key={item.name}>{label(item)}</li>
      ))}
    </ul>
  );
}

function PermissionNames({ names }: { names: string[] }) {
  const describe = usePermissionLabel();
  return (
    <ul>
      {names.map((name) => {
        const { label, hint } = describe(name);
        return (
          <li key={name} data-testid={name}>
            {label}|{hint ?? 'no hint'}
          </li>
        );
      })}
    </ul>
  );
}

describe('role and permission labels', () => {
  afterEach(() => {
    activateLocale('en');
  });

  it('an untouched operator is shown as Оператор in Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<RoleNames />, {
      clock,
      fetch: serve([role({ name: 'operator', builtin: true })], 'en'),
    });

    expect(await screen.findByText('Оператор')).toBeInTheDocument();
  });

  it('a stored label beats the constant', async () => {
    renderInApp(<RoleNames />, {
      clock,
      fetch: serve([role({ name: 'operator', builtin: true, labels: { en: 'Floor cat' } })]),
    });

    expect(await screen.findByText('Floor cat')).toBeInTheDocument();
    expect(screen.queryByText('Operator')).toBeNull();
  });

  it('a custom role without labels shows its machine name', async () => {
    renderInApp(<RoleNames />, { clock, fetch: serve([role({ name: 'camera_watchers' })]) });

    expect(await screen.findByText('camera_watchers')).toBeInTheDocument();
  });

  it('built-in roles are listed first in the constant order, the rest by label', async () => {
    renderInApp(<RoleNames />, {
      clock,
      fetch: serve([
        role({ name: 'zoomies', labels: { en: 'Zoomies crew' } }),
        role({ name: 'viewer', builtin: true }),
        role({ name: 'camera_watchers', labels: { en: 'Camera watchers' } }),
        role({ name: 'admin', builtin: true, isAdmin: true }),
        role({ name: 'operator', builtin: true }),
      ]),
    });

    await screen.findByText('Admin');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Admin',
      'Operator',
      'Viewer',
      'Camera watchers',
      'Zoomies crew',
    ]);
  });

  it('permission labels fall back to the name', async () => {
    renderInApp(<PermissionNames names={['printers.view', 'feathers.dust', 'laser.mouse']} />, {
      clock,
      fetch: serve([]),
    });

    expect(await screen.findByTestId('printers.view')).toHaveTextContent(
      'View printers|see printers',
    );
    expect(await screen.findByText('Dust the feathers|no hint')).toBeInTheDocument();
    expect(screen.getByTestId('laser.mouse')).toHaveTextContent('laser.mouse|no hint');
  });

  it('the permission to download the farm reads as a permission, the button as an action', async () => {
    activateLocale('uk');
    renderInApp(<PermissionNames names={['farm.backup']} />, { clock, fetch: serve([]) });

    expect(await screen.findByTestId('farm.backup')).toHaveTextContent(/^Завантажувати ферму\|/);
    expect(i18n._(msg`Download the farm`)).toBe('Завантажити ферму');
  });
});
