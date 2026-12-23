import { describe, expect, it } from 'vitest';
import { type DeliveryRecord, planDelivery } from './builtin-delivery.ts';
import { BUILTIN_ROLES, type BuiltinRole } from './builtin-roles.ts';

function role(name: string, permissions: string[], isAdmin = false): BuiltinRole {
  return { name, isAdmin, labels: { en: name, uk: name }, permissions };
}

const admin = role('admin', [], true);
const operator = role('operator', ['printers.view', 'printers.operate', 'printers.clear']);
const viewer = role('viewer', ['printers.view', 'printers.clear']);
const kiosk = role('kiosk', ['printers.view']);
const defs = [admin, operator, viewer, kiosk];

describe('planDelivery', () => {
  it('the example from the spec', () => {
    const record: DeliveryRecord = {
      admin: [],
      operator: ['printers.view', 'printers.operate'],
      viewer: ['printers.view'],
    };
    const plan = planDelivery(defs, record, new Set(['admin', 'operator']));
    expect(plan.create).toEqual([kiosk]);
    expect(plan.add).toEqual([{ name: 'operator', permissions: ['printers.clear'] }]);
    expect(plan.record).toEqual({
      admin: [],
      operator: ['printers.view', 'printers.operate', 'printers.clear'],
      viewer: ['printers.view', 'printers.clear'],
      kiosk: ['printers.view'],
    });
  });

  it('a permission the owner removed is not added again', () => {
    const record = { operator: ['printers.view', 'printers.operate', 'printers.clear'] };
    const plan = planDelivery([operator], record, new Set(['operator']));
    expect(plan.add).toEqual([]);
    expect(plan.create).toEqual([]);
  });

  it('a deleted role is not created again', () => {
    const plan = planDelivery([viewer], { viewer: ['printers.view'] }, new Set());
    expect(plan.create).toEqual([]);
    expect(plan.add).toEqual([]);
    expect(plan.record.viewer).toEqual(['printers.view', 'printers.clear']);
  });

  it('a role the owner made with the name of a new built-in role is left alone', () => {
    const plan = planDelivery([kiosk], {}, new Set(['kiosk']));
    expect(plan.create).toEqual([]);
    expect(plan.add).toEqual([]);
    expect(plan.record).toEqual({ kiosk: ['printers.view'] });
  });

  it('running it again on its own result changes nothing', () => {
    const first = planDelivery(defs, { operator: ['printers.view'] }, new Set(['operator']));
    const second = planDelivery(defs, first.record, new Set(['admin', 'operator', 'kiosk']));
    expect(second.create).toEqual([]);
    expect(second.add).toEqual([]);
    expect(second.record).toEqual(first.record);
  });

  it('a null record treats every role as new', () => {
    const plan = planDelivery(defs, null, new Set());
    expect(plan.create).toEqual(defs);
    expect(plan.add).toEqual([]);
    expect(Object.keys(plan.record)).toEqual(['admin', 'operator', 'viewer', 'kiosk']);
  });

  it('keeps permissions and roles the definitions no longer list', () => {
    const record = { operator: ['printers.dance'], scratcher: ['printers.view'] };
    const plan = planDelivery([operator], record, new Set(['operator']));
    expect(plan.record).toEqual({
      operator: ['printers.dance', 'printers.view', 'printers.operate', 'printers.clear'],
      scratcher: ['printers.view'],
    });
    expect(plan.add).toEqual([
      { name: 'operator', permissions: ['printers.view', 'printers.operate', 'printers.clear'] },
    ]);
  });

  it('the inputs are not changed', () => {
    const record = Object.freeze({ operator: Object.freeze(['printers.view']) });
    const existing = new Set(['operator']);
    const frozenDefs = Object.freeze(defs.map((d) => Object.freeze({ ...d })));
    const plan = planDelivery(frozenDefs, record, existing);
    expect(record).toEqual({ operator: ['printers.view'] });
    expect([...existing]).toEqual(['operator']);
    plan.record.operator = [];
    expect(record.operator).toEqual(['printers.view']);
  });
});

describe('the camera light permissions', () => {
  it('an install that was delivered the old defaults gets the new light permissions added, and the manager, dispatcher and kiosk roles', () => {
    const record: DeliveryRecord = {
      admin: [],
      operator: ['notifications.view', 'printers.operate', 'printers.view', 'tokens.own'],
      viewer: ['notifications.view', 'printers.view'],
    };
    const plan = planDelivery(BUILTIN_ROLES, record, new Set(['admin', 'operator', 'viewer']));
    // A built-in role a later version brings is delivered to an old install, holding nobody until
    // an admin gives it to someone (notifications plan R7).
    expect(plan.create.map((role) => role.name)).toEqual(['manager', 'dispatcher', 'kiosk']);
    expect(plan.add).toEqual([
      {
        name: 'operator',
        permissions: [
          'catalog.view',
          'commands.give',
          'filaments.map',
          'files.confirm',
          'files.distribute',
          'files.upload',
          'lights.control',
          'lights.use',
          'orders.view',
          'presence.report',
          'presence.view',
          'printers.control',
          'printers.maintain',
          'printers.measure',
          'prints.cancel',
          'prints.pause',
          'prints.reject',
          'prints.start',
          'questions.ask',
          'queues.rows',
          'queues.view',
          'rejects.view',
          'scheduler.mode',
        ],
      },
      {
        name: 'viewer',
        permissions: [
          'catalog.view',
          'lights.use',
          'orders.view',
          'questions.ask',
          'queues.view',
          'rejects.view',
        ],
      },
    ]);
    expect(plan.record.operator).toContain('lights.control');
    expect(plan.record.viewer).toContain('lights.use');
  });
});

describe('the files and printing permissions', () => {
  it('an install delivered before M2b gets files.upload, files.confirm and prints.start for operators', () => {
    const operator = BUILTIN_ROLES.find((role) => role.name === 'operator')?.permissions ?? [];
    const viewer = BUILTIN_ROLES.find((role) => role.name === 'viewer')?.permissions ?? [];
    const added = ['files.confirm', 'files.upload', 'prints.start'];
    const record: DeliveryRecord = {
      admin: [],
      operator: operator.filter((name) => !added.includes(name)),
      viewer: [...viewer],
    };
    const plan = planDelivery(BUILTIN_ROLES, record, new Set(['admin', 'operator', 'viewer']));
    expect(plan.add).toEqual([{ name: 'operator', permissions: added }]);
  });
});

describe('the catalog permissions', () => {
  it('an install delivered before the catalog gets the operator’s catalog permission', () => {
    const operator = BUILTIN_ROLES.find((role) => role.name === 'operator')?.permissions ?? [];
    const viewer = BUILTIN_ROLES.find((role) => role.name === 'viewer')?.permissions ?? [];
    const before = operator.filter((name) => name !== 'filaments.map');
    const record: DeliveryRecord = {
      admin: [],
      operator: [...before],
      viewer: [...viewer],
    };
    const plan = planDelivery(BUILTIN_ROLES, record, new Set(['admin', 'operator', 'viewer']));
    expect(plan.add).toEqual([{ name: 'operator', permissions: ['filaments.map'] }]);
  });
});

describe('the production view permissions', () => {
  it('an install delivered before them gets the operator’s six views and the viewer’s five', () => {
    const views = ['catalog.view', 'orders.view', 'presence.view', 'queues.view', 'rejects.view'];
    const without = (name: string) =>
      (BUILTIN_ROLES.find((role) => role.name === name)?.permissions ?? []).filter(
        (permission) => !views.includes(permission),
      );
    const record: DeliveryRecord = {
      admin: [],
      operator: without('operator'),
      viewer: without('viewer'),
    };
    const plan = planDelivery(BUILTIN_ROLES, record, new Set(['admin', 'operator', 'viewer']));
    expect(plan.add).toEqual([
      { name: 'operator', permissions: views },
      { name: 'viewer', permissions: views.filter((name) => name !== 'presence.view') },
    ]);
  });
});

describe('the manager role and the dispatcher catching up (roles matrix design)', () => {
  /** The defaults the release before the manager role delivered. */
  function before(): DeliveryRecord {
    const without = (name: string, dropped: readonly string[]) =>
      (BUILTIN_ROLES.find((role) => role.name === name)?.permissions ?? []).filter(
        (permission) => !dropped.includes(permission),
      );
    return {
      admin: [],
      operator: without('operator', ['presence.report']),
      dispatcher: without('dispatcher', ['presence.report', 'printers.measure', 'queues.rows']),
      viewer: without('viewer', []),
      kiosk: without('kiosk', []),
    };
  }

  it('a farm delivered before gets the manager role and three permissions on its next start', () => {
    const existing = new Set(['admin', 'operator', 'dispatcher', 'viewer', 'kiosk']);
    const plan = planDelivery(BUILTIN_ROLES, before(), existing);
    expect(plan.create.map((role) => role.name)).toEqual(['manager']);
    expect(plan.add).toEqual([
      { name: 'operator', permissions: ['presence.report'] },
      { name: 'dispatcher', permissions: ['presence.report', 'printers.measure', 'queues.rows'] },
    ]);
    // The second start finds nothing to do.
    const again = planDelivery(BUILTIN_ROLES, plan.record, new Set([...existing, 'manager']));
    expect(again.create).toEqual([]);
    expect(again.add).toEqual([]);
  });

  it('leaves alone a role called manager that the owner made, and a dispatcher the owner deleted', () => {
    const plan = planDelivery(
      BUILTIN_ROLES,
      before(),
      new Set(['admin', 'operator', 'viewer', 'kiosk', 'manager']),
    );
    expect(plan.create).toEqual([]);
    expect(plan.add).toEqual([{ name: 'operator', permissions: ['presence.report'] }]);
    expect(plan.record.manager).toContain('orders.manage');
    expect(plan.record.dispatcher).toContain('queues.rows');
  });
});
