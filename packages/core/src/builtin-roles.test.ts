import { describe, expect, it } from 'vitest';
import {
  BUILTIN_ROLES,
  builtinRole,
  isBuiltinRole,
  isRoleName,
  pickText,
  roleLabel,
} from './builtin-roles.ts';
import { LANGUAGES } from './settings.ts';

describe('built-in roles', () => {
  it('every built-in role has a label in every supported language', () => {
    for (const role of BUILTIN_ROLES) {
      for (const language of LANGUAGES) {
        expect(role.labels[language], `${role.name} / ${language}`).toBeTypeOf('string');
        expect(role.labels[language].length).toBeGreaterThan(0);
      }
    }
  });

  it('only admin is the admin role', () => {
    const admins = BUILTIN_ROLES.filter((role) => role.isAdmin);
    expect(admins.map((role) => role.name)).toEqual(['admin']);
  });

  it('lists the default permissions of operator and viewer', () => {
    expect(builtinRole('operator')?.permissions).toEqual([
      'catalog.view',
      'commands.give',
      'filaments.map',
      'files.confirm',
      'files.distribute',
      'files.upload',
      'lights.control',
      'lights.use',
      'notifications.view',
      'orders.view',
      'presence.report',
      'presence.view',
      'printers.control',
      'printers.maintain',
      'printers.measure',
      'printers.operate',
      'printers.view',
      'prints.cancel',
      'prints.pause',
      'prints.reject',
      'prints.start',
      'questions.ask',
      'queues.rows',
      'queues.view',
      'rejects.view',
      'scheduler.mode',
      'tokens.own',
    ]);
    expect(builtinRole('viewer')?.permissions).toEqual([
      'catalog.view',
      'lights.use',
      'notifications.view',
      'orders.view',
      'printers.view',
      'questions.ask',
      'queues.view',
      'rejects.view',
    ]);
    expect(builtinRole('admin')?.permissions).toEqual([]);
  });

  it('gives commands to those who work at the farm, not to a viewer or a screen', () => {
    const may = BUILTIN_ROLES.filter((role) => role.permissions.includes('commands.give'));
    expect(may.map((role) => role.name)).toEqual(['manager', 'operator', 'dispatcher']);
  });

  it('lists the roles from the strongest to the weakest', () => {
    expect(BUILTIN_ROLES.map((role) => role.name)).toEqual([
      'admin',
      'manager',
      'operator',
      'dispatcher',
      'viewer',
      'kiosk',
    ]);
  });

  it('the manager runs production and sets up printers, not the server', () => {
    expect(builtinRole('manager')?.permissions).toEqual([
      'ai.connect',
      'blocks.manage',
      'catalog.manage',
      'catalog.merge',
      'catalog.view',
      'clearing.hold',
      'commands.give',
      'filaments.density',
      'filaments.map',
      'files.confirm',
      'files.distribute',
      'files.upload',
      'lights.control',
      'lights.use',
      'locations.manage',
      'notifications.manage',
      'notifications.view',
      'orders.manage',
      'orders.view',
      'power.manage',
      'presence.manage',
      'presence.report',
      'presence.view',
      'printers.archive',
      'printers.control',
      'printers.klipper_config',
      'printers.macros',
      'printers.maintain',
      'printers.manage',
      'printers.measure',
      'printers.operate',
      'printers.view',
      'prints.cancel',
      'prints.override',
      'prints.pause',
      'prints.reject',
      'prints.start',
      'questions.ask',
      'queues.manage',
      'queues.rows',
      'queues.view',
      'rejects.view',
      'scheduler.mode',
      'teams.manage',
      'tokens.own',
    ]);
    expect(builtinRole('manager')?.labels).toEqual({ en: 'Manager', uk: 'Менеджер' });
  });

  it('the manager holds everything the operator holds', () => {
    const manager = builtinRole('manager')?.permissions ?? [];
    for (const name of builtinRole('operator')?.permissions ?? []) expect(manager).toContain(name);
  });

  it('the dispatcher is an operator who hears of failures at any hour', () => {
    expect(builtinRole('dispatcher')?.permissions).toEqual(
      [...(builtinRole('operator')?.permissions ?? []), 'prints.dispatch'].sort(),
    );
  });

  it('only the dispatcher hears of failures at any hour', () => {
    const holders = BUILTIN_ROLES.filter((role) => role.permissions.includes('prints.dispatch'));
    expect(holders.map((role) => role.name)).toEqual(['dispatcher']);
  });

  it('no built-in role but admin holds what reaches the server itself', () => {
    const adminOnly = [
      'users.manage',
      'roles.manage',
      'lights.manage',
      'settings.manage',
      'farm.backup',
      'farm.restore',
      'kiosks.manage',
      'logs.manage',
      'system.view',
      'channels.link',
      'channels.credentials',
      'passwords.reset',
      'scheduler.decide',
      'printers.console',
    ];
    for (const role of BUILTIN_ROLES) {
      for (const name of adminOnly)
        expect(role.permissions, `${role.name} ${name}`).not.toContain(name);
    }
  });

  it('every list is sorted and has no repeats', () => {
    for (const role of BUILTIN_ROLES) {
      expect(role.permissions, role.name).toEqual([...new Set(role.permissions)].sort());
    }
  });

  it('operator has prints.reject and not queues.manage', () => {
    const held = builtinRole('operator')?.permissions ?? [];
    expect(held).toContain('prints.reject');
    expect(held).not.toContain('queues.manage');
    expect(builtinRole('viewer')?.permissions).not.toContain('prints.reject');
    expect(builtinRole('viewer')?.permissions).not.toContain('queues.manage');
  });

  it('viewer holds lights.use only of the three', () => {
    const held = builtinRole('viewer')?.permissions ?? [];
    expect(held.filter((name) => name.startsWith('lights.'))).toEqual(['lights.use']);
  });

  it('operator holds lights.use and lights.control', () => {
    const held = builtinRole('operator')?.permissions ?? [];
    expect(held.filter((name) => name.startsWith('lights.'))).toEqual([
      'lights.control',
      'lights.use',
    ]);
  });

  it('no built-in role but admin deletes printers for good; only the manager archives them', () => {
    for (const role of BUILTIN_ROLES) {
      expect(role.permissions, role.name).not.toContain('printers.delete');
      if (role.name !== 'manager') {
        expect(role.permissions, role.name).not.toContain('printers.archive');
      }
    }
  });

  it('only admin and the manager write filament densities to Spoolman', () => {
    for (const role of BUILTIN_ROLES.filter((one) => one.name !== 'manager')) {
      expect(role.permissions).not.toContain('filaments.density');
    }
    expect(builtinRole('manager')?.permissions).toContain('filaments.density');
  });

  it('operators get files.upload, files.confirm and prints.start, not prints.override', () => {
    const held = builtinRole('operator')?.permissions ?? [];
    expect(held).toEqual(expect.arrayContaining(['files.upload', 'files.confirm', 'prints.start']));
    expect(held).not.toContain('prints.override');
    expect(builtinRole('viewer')?.permissions).not.toContain('files.upload');
  });

  it('the operator role holds filaments.map', () => {
    const held = builtinRole('operator')?.permissions ?? [];
    expect(held).toContain('filaments.map');
    expect(held).not.toContain('catalog.manage');
    expect(held).not.toContain('orders.manage');
  });

  it('the viewer role holds none of the five catalog permissions', () => {
    const held = builtinRole('viewer')?.permissions ?? [];
    for (const name of ['catalog.manage', 'filaments.map', 'orders.manage']) {
      expect(held).not.toContain(name);
    }
  });

  it('knows which names are built in', () => {
    expect(isBuiltinRole('operator')).toBe(true);
    expect(isBuiltinRole('camera_watchers')).toBe(false);
    expect(builtinRole('camera_watchers')).toBeUndefined();
  });

  it('role names follow the machine name format', () => {
    expect(isRoleName('camera_watchers')).toBe(true);
    expect(isRoleName('Camera')).toBe(false);
    expect(isRoleName('1cam')).toBe(false);
    expect(isRoleName('cam-watchers')).toBe(false);
    expect(isRoleName('')).toBe(false);
    expect(isRoleName('a'.repeat(33))).toBe(false);
    expect(isRoleName('a'.repeat(32))).toBe(true);
  });
});

describe('pickText', () => {
  it('takes the viewer language, then the farm language, else null', () => {
    expect(pickText({ en: 'Cats', uk: 'Коти' }, 'uk', 'en')).toBe('Коти');
    expect(pickText({ en: 'Cats' }, 'uk', 'en')).toBe('Cats');
    expect(pickText({ uk: 'Коти' }, 'en', 'en')).toBeNull();
    expect(pickText({}, 'uk', 'en')).toBeNull();
    expect(pickText(undefined, 'uk', 'en')).toBeNull();
  });

  it('counts an empty string as missing', () => {
    expect(pickText({ en: 'Cats', uk: '' }, 'uk', 'en')).toBe('Cats');
    expect(pickText({ en: '', uk: '' }, 'uk', 'en')).toBeNull();
  });
});

describe('roleLabel', () => {
  it('label order', () => {
    expect(roleLabel({ name: 'operator', labels: { uk: 'Старший' } }, 'uk', 'en')).toBe('Старший');
    expect(roleLabel({ name: 'operator', labels: {} }, 'uk', 'en')).toBe('Оператор');
    expect(
      roleLabel({ name: 'camera_watchers', labels: { en: 'Camera watchers' } }, 'uk', 'en'),
    ).toBe('Camera watchers');
    expect(roleLabel({ name: 'camera_watchers', labels: {} }, 'uk', 'en')).toBe('camera_watchers');
    expect(roleLabel({ name: 'operator', labels: { en: 'Senior' } }, 'uk', 'en')).toBe('Оператор');
  });

  it('ignores empty stored labels', () => {
    expect(roleLabel({ name: 'viewer', labels: { uk: '' } }, 'uk', 'en')).toBe('Глядач');
    expect(roleLabel({ name: 'camera_watchers', labels: { uk: '' } }, 'uk', 'en')).toBe(
      'camera_watchers',
    );
  });
});
