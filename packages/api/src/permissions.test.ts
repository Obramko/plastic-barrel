import { BUILTIN_ROLES } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { createPermissionRegistry, isPermission, PERMISSIONS } from './permissions.ts';

describe('permission registry', () => {
  it('lists the core permissions with no texts', () => {
    const registry = createPermissionRegistry(PERMISSIONS);
    expect(registry.list()).toEqual(PERMISSIONS.map((name) => ({ name, labels: {}, hints: {} })));
  });

  it('a declared permission shows its labels and hints', () => {
    const registry = createPermissionRegistry(PERMISSIONS);
    registry.declare({
      name: 'kiosks.manage',
      labels: { en: 'Manage kiosks', uk: 'Керування кіосками' },
      hints: { en: 'Set up the kiosk screens' },
    });
    const declared = registry.list().filter((permission) => permission.name === 'kiosks.manage');
    expect(declared).toEqual([
      {
        name: 'kiosks.manage',
        labels: { en: 'Manage kiosks', uk: 'Керування кіосками' },
        hints: { en: 'Set up the kiosk screens' },
      },
    ]);
  });

  it('declaring a core name twice throws', () => {
    const registry = createPermissionRegistry(PERMISSIONS);
    expect(() => registry.declare({ name: 'printers.view', labels: {}, hints: {} })).toThrow();

    registry.declare({ name: 'kiosks.manage', labels: {}, hints: {} });
    expect(() => registry.declare({ name: 'kiosks.manage', labels: {}, hints: {} })).toThrow();
  });

  it('PERMISSIONS includes printers.archive and printers.delete', () => {
    expect(PERMISSIONS).toContain('printers.archive');
    expect(PERMISSIONS).toContain('printers.delete');
    expect(isPermission('printers.archive')).toBe(true);
    expect(isPermission('printers.delete')).toBe(true);
  });

  it('every default permission of a built-in role is a core permission', () => {
    for (const role of BUILTIN_ROLES) {
      for (const permission of role.permissions) {
        expect(isPermission(permission), `${role.name}: ${permission}`).toBe(true);
      }
    }
  });
});
