import { describe, expect, it } from 'vitest';
import {
  forControllers,
  groupChatsGet,
  NOW_JOIN_S,
  NOW_REPEAT_S,
  routeOf,
} from './notification-route.ts';

const idle = { printing: false };
const printing = { printing: true };

describe('routeOf', () => {
  it('print_paused is now, rings, waits at night', () => {
    expect(routeOf('print_paused', 'runout', printing)).toEqual({
      shelf: 'now',
      ring: true,
      onSite: true,
      dispatchers: true,
      actor: false,
      atNight: false,
      afterS: 0,
      ownAudience: false,
    });
    expect(routeOf('filament_change_needed', 'Cat PLA Pink', printing).shelf).toBe('now');
  });

  it('a failed or cancelled print is now and waits at night', () => {
    for (const kind of ['print_failed', 'print_cancelled'] as const) {
      const route = routeOf(kind, null, idle);
      expect(route.shelf).toBe('now');
      expect(route.dispatchers).toBe(true);
      expect(route.atNight).toBe(false);
    }
  });

  it('a hardware warning is now and reaches the dispatcher at night', () => {
    const route = routeOf('printer_warning', 'driver_overheating', idle);
    expect(route.shelf).toBe('now');
    expect(route.ring).toBe(true);
    expect(route.dispatchers).toBe(true);
    expect(route.atNight).toBe(true);
  });

  it('left_on reaches the dispatcher at night', () => {
    expect(routeOf('printer_warning', 'left_on', idle)).toMatchObject({
      shelf: 'now',
      dispatchers: true,
      atNight: true,
    });
  });

  it('paused_hot_nozzle reaches the dispatcher at night', () => {
    expect(routeOf('printer_warning', 'paused_hot_nozzle', printing)).toMatchObject({
      shelf: 'now',
      dispatchers: true,
      atNight: true,
    });
  });

  it('a check after a restart of the manager or a restore is log', () => {
    for (const reason of [
      'restart',
      'restored',
      'unclean_shutdown',
      'left_out_of_service',
      'first_connection',
    ]) {
      expect(routeOf('needs_check', reason, idle).shelf).toBe('log');
    }
  });

  it('a check after a failure is now', () => {
    for (const reason of [
      'print_failed',
      'print_cancelled',
      'klipper_error',
      'emergency_stop',
      'reconnected',
      'preheat_timeout',
      'homing_failed',
    ]) {
      expect(routeOf('needs_check', reason, idle)).toMatchObject({ shelf: 'now', atNight: false });
    }
  });

  it('printer_offline while printing is now, else dispatcher without a ring', () => {
    expect(routeOf('printer_offline', null, printing)).toMatchObject({
      shelf: 'now',
      ring: true,
      onSite: true,
      dispatchers: true,
    });
    expect(routeOf('printer_offline', null, idle)).toMatchObject({
      shelf: 'dispatcher',
      ring: false,
      onSite: false,
      dispatchers: true,
      atNight: true,
    });
  });

  it('a return goes to the dispatcher shelf without a sound', () => {
    expect(routeOf('printer_online', null, idle)).toMatchObject({
      shelf: 'dispatcher',
      ring: false,
    });
    expect(routeOf('printers_reachable', null, idle)).toMatchObject({ shelf: 'dispatcher' });
  });

  it('a location that lost every printer goes where an offline printer goes', () => {
    expect(routeOf('printers_unreachable', null, idle).shelf).toBe('dispatcher');
    expect(routeOf('printers_unreachable', null, { printing: true }).shelf).toBe('now');
  });

  it('bed_out_of_level is dispatcher after 300 seconds without a ring', () => {
    for (const reason of ['bed_out_of_level', 'light_stuck_on']) {
      expect(routeOf('printer_warning', reason, idle)).toMatchObject({
        shelf: 'dispatcher',
        ring: false,
        dispatchers: true,
        onSite: false,
        afterS: 300,
      });
    }
  });

  it('spoolman_mismatch is log', () => {
    expect(routeOf('printer_warning', 'spoolman_mismatch', idle).shelf).toBe('log');
    expect(routeOf('printer_warning', 'software_warning', idle).shelf).toBe('log');
  });

  it('klipper stopping is now and waits at night', () => {
    expect(routeOf('printer_warning', 'klipper_shutdown', idle)).toMatchObject({
      shelf: 'now',
      atNight: false,
    });
  });

  it('run_needs_details goes to the person who acted without a ring', () => {
    expect(routeOf('run_needs_details', '', idle)).toMatchObject({
      shelf: 'dispatcher',
      ring: false,
      actor: true,
      dispatchers: false,
      onSite: false,
    });
  });

  it('print_start_failed is dispatcher with a ring', () => {
    for (const kind of ['print_start_failed', 'repeat_not_started'] as const) {
      expect(routeOf(kind, 'refused', idle)).toMatchObject({
        shelf: 'dispatcher',
        ring: true,
        actor: true,
        dispatchers: true,
        atNight: true,
      });
    }
  });

  it('one_off_waiting reaches the dispatchers and the sender', () => {
    expect(routeOf('one_off_waiting', null, idle)).toMatchObject({
      shelf: 'dispatcher',
      ring: true,
      actor: true,
      dispatchers: true,
    });
  });

  it('the spool question and a refused “spool replaced” reach the people on site only', () => {
    for (const kind of ['spool_replaced_question', 'spool_replaced_refused'] as const) {
      expect(routeOf(kind, null, printing)).toMatchObject({
        shelf: 'now',
        onSite: true,
        dispatchers: false,
        atNight: false,
      });
    }
  });

  it('upload_waiting and the other file kinds are log', () => {
    for (const kind of ['upload_waiting', 'plate_version_added', 'distribution_failed'] as const) {
      expect(routeOf(kind, null, idle).shelf).toBe('log');
    }
  });

  it('the AI key notifications are log, for no chat', () => {
    expect(routeOf('ai_key_expiring', 'c1', idle)).toMatchObject({
      shelf: 'log',
      dispatchers: false,
    });
    expect(routeOf('ai_key_rejected', 'c1', idle)).toMatchObject({
      shelf: 'log',
      dispatchers: false,
    });
  });

  it('catalog_rate_limited is log', () => {
    expect(routeOf('catalog_rate_limited', 'token', idle).shelf).toBe('log');
  });

  it('visit_declined goes to the dispatchers without a ring', () => {
    expect(routeOf('visit_declined', 'Mittens, Socks', idle)).toMatchObject({
      shelf: 'dispatcher',
      ring: false,
      dispatchers: true,
    });
  });

  it('print_finished is visit', () => {
    expect(routeOf('print_finished', null, idle)).toMatchObject({
      shelf: 'visit',
      onSite: true,
      dispatchers: false,
    });
  });

  it('a hold keeps its own audience', () => {
    for (const kind of [
      'clearing_hold_set',
      'clearing_hold_changed',
      'clearing_hold_ended',
      'print_block_set',
      'print_block_changed',
      'print_block_lifted',
      'scheduler_mode_changed',
      'manual_left',
      'spool_change_now',
    ] as const) {
      expect(routeOf(kind, null, idle)).toMatchObject({ ownAudience: true, ring: true });
    }
  });

  it('a printer sent to repair goes quietly to the people its raiser names', () => {
    expect(routeOf('sent_to_repair', 'clogged_nozzle', idle)).toMatchObject({
      shelf: 'now',
      ownAudience: true,
      ring: false,
    });
  });

  it('group chats may get every shelf but the log; their own routing decides', () => {
    expect(groupChatsGet('now')).toBe(true);
    expect(groupChatsGet('visit')).toBe(true);
    expect(groupChatsGet('dispatcher')).toBe(true);
    expect(groupChatsGet('log')).toBe(false);
  });

  it('joins within a minute and repeats after 15 minutes', () => {
    expect(NOW_JOIN_S).toBe(60);
    expect(NOW_REPEAT_S).toBe(900);
  });
});

describe('forControllers', () => {
  it('a pause, a filament change and heat left on are for the people who may control printers', () => {
    expect(forControllers('print_paused', 'runout')).toBe(true);
    expect(forControllers('print_paused', null)).toBe(true);
    expect(forControllers('filament_change_needed', 'Cat PLA Pink')).toBe(true);
    expect(forControllers('printer_warning', 'left_on')).toBe(true);
    expect(forControllers('printer_warning', 'paused_hot_nozzle')).toBe(true);
  });

  it('every other notification keeps its people', () => {
    expect(forControllers('print_failed', null)).toBe(false);
    expect(forControllers('print_finished', null)).toBe(false);
    expect(forControllers('needs_check', 'emergency_stop')).toBe(false);
    expect(forControllers('printer_warning', 'host_under_voltage')).toBe(false);
    expect(forControllers('printer_warning', null)).toBe(false);
    expect(forControllers('sent_to_repair', null)).toBe(false);
  });
});
