import { BUILTIN_ROLES } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import {
  BOARD_PERMISSIONS,
  createPermissionRegistry,
  isPermission,
  KIOSK_PERMISSIONS,
  PERMISSION_KIOSK,
  PERMISSIONS,
} from './permissions.ts';

describe('permission registry', () => {
  it('lists the core permissions with no texts', () => {
    const registry = createPermissionRegistry(PERMISSIONS);
    expect(registry.list()).toEqual(PERMISSIONS.map((name) => ({ name, labels: {}, hints: {} })));
  });

  it('a declared permission shows its labels and hints', () => {
    const registry = createPermissionRegistry(PERMISSIONS);
    registry.declare({
      name: 'catnip.manage',
      labels: { en: 'Manage catnip', uk: 'Керування котячою м’ятою' },
      hints: { en: 'Fill the catnip jars' },
    });
    const declared = registry.list().filter((permission) => permission.name === 'catnip.manage');
    expect(declared).toEqual([
      {
        name: 'catnip.manage',
        labels: { en: 'Manage catnip', uk: 'Керування котячою м’ятою' },
        hints: { en: 'Fill the catnip jars' },
      },
    ]);
  });

  it('declaring a core name twice throws', () => {
    const registry = createPermissionRegistry(PERMISSIONS);
    expect(() => registry.declare({ name: 'printers.view', labels: {}, hints: {} })).toThrow();

    registry.declare({ name: 'catnip.manage', labels: {}, hints: {} });
    expect(() => registry.declare({ name: 'catnip.manage', labels: {}, hints: {} })).toThrow();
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

  it('every permission says whether a kiosk may hold it, and only eight may (kiosk design, section 1; printer control spec 10.4; clear-to-repair spec 6.2)', () => {
    expect(Object.keys(PERMISSION_KIOSK).sort()).toEqual([...PERMISSIONS].sort());
    expect(PERMISSIONS.filter((permission) => PERMISSION_KIOSK[permission]).sort()).toEqual([
      'notifications.view',
      'printers.control',
      'printers.maintain',
      'printers.operate',
      'printers.view',
      'prints.cancel',
      'prints.pause',
      'prints.reject',
    ]);
    expect([...KIOSK_PERMISSIONS].sort()).toEqual([
      'notifications.view',
      'printers.control',
      'printers.maintain',
      'printers.operate',
      'printers.view',
      'prints.cancel',
      'prints.pause',
      'prints.reject',
    ]);
    expect(PERMISSION_KIOSK['printers.macros']).toBe(false);
    expect(PERMISSION_KIOSK['printers.console']).toBe(false);
    expect(PERMISSION_KIOSK['printers.klipper_config']).toBe(false);
    expect([...BOARD_PERMISSIONS]).toEqual(['printers.view']);
  });

  it('knows system.view and logs.manage, which no kiosk may hold', () => {
    expect(isPermission('system.view')).toBe(true);
    expect(isPermission('logs.manage')).toBe(true);
    expect(PERMISSION_KIOSK['system.view']).toBe(false);
    expect(PERMISSION_KIOSK['logs.manage']).toBe(false);
  });

  it('knows farm.backup and farm.restore, which no kiosk may hold', () => {
    expect(isPermission('farm.backup')).toBe(true);
    expect(isPermission('farm.restore')).toBe(true);
    expect(PERMISSION_KIOSK['farm.backup']).toBe(false);
    expect(PERMISSION_KIOSK['farm.restore']).toBe(false);
  });

  it('knows scheduler.mode, which no kiosk may hold (scheduler switch spec 4.1, 4.2)', () => {
    expect(isPermission('scheduler.mode')).toBe(true);
    expect(PERMISSION_KIOSK['scheduler.mode']).toBe(false);
  });

  it('knows kiosks.manage, which no kiosk may hold', () => {
    expect(isPermission('kiosks.manage')).toBe(true);
    expect(PERMISSION_KIOSK['kiosks.manage']).toBe(false);
  });

  it('installs the built-in kiosk role with the permissions a kiosk may hold', () => {
    const kiosk = BUILTIN_ROLES.find((role) => role.name === 'kiosk');
    expect(kiosk).toEqual({
      name: 'kiosk',
      isAdmin: false,
      labels: { en: 'Kiosk', uk: 'Кіоск' },
      permissions: [
        'notifications.view',
        'printers.control',
        'printers.maintain',
        'printers.operate',
        'printers.view',
        'prints.cancel',
        'prints.pause',
      ],
    });
  });

  it('knows printers.klipper_config, which of the built-in roles only admin and manager hold', () => {
    expect(isPermission('printers.klipper_config')).toBe(true);
    const holders = BUILTIN_ROLES.filter((role) =>
      role.permissions.includes('printers.klipper_config'),
    );
    expect(holders.map((role) => role.name)).toEqual(['manager']);
  });
});
