import { describe, expect, it } from 'vitest';
import { createWriteGuard, stepLine, WriteRefusedError } from './write-guard.ts';

const guard = createWriteGuard();
const tiger = {
  heaters: [
    { id: 'heater_bed', maxTempC: 120 },
    { id: 'extruder', maxTempC: 300 },
  ],
};

describe('the write guard', () => {
  it('lets the lines of typed steps through', () => {
    const lines = [
      stepLine({ kind: 'set_heater', heater: 'heater_bed', targetC: 60 }),
      stepLine({ kind: 'heaters_off' }),
      stepLine({ kind: 'motors_off' }),
    ];
    expect(lines).toEqual([
      'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60',
      'TURN_OFF_HEATERS',
      'M84',
    ]);
    expect(() => guard.gcode(lines, tiger)).not.toThrow();
  });

  it.each([
    ['SAVE_CONFIG'],
    ['M112'],
    ['RESTART'],
    ['FIRMWARE_RESTART'],
    ['SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60\nSAVE_CONFIG'],
    ['G28'],
    ['set_heater_temperature heater=heater_bed target=60'],
  ])('the guard refuses %j inside printer.gcode.script', (line) => {
    expect(() => guard.gcode([line], tiger)).toThrow(WriteRefusedError);
  });

  it('a heater the printer never listed is refused', () => {
    expect(() =>
      guard.gcode([stepLine({ kind: 'set_heater', heater: 'chamber', targetC: 40 })], tiger),
    ).toThrow('no heater chamber');
  });

  it('a target above the heater limit is refused', () => {
    expect(() =>
      guard.gcode([stepLine({ kind: 'set_heater', heater: 'heater_bed', targetC: 121 })], tiger),
    ).toThrow(WriteRefusedError);
  });

  it('refuses printer.gcode.script outside the typed steps and unknown methods', () => {
    expect(() => guard.rpc('printer.gcode.script', { script: 'M84' })).toThrow(WriteRefusedError);
    expect(() => guard.rpc('printer.print.cancel', {})).toThrow(WriteRefusedError);
    expect(() => guard.rpc('machine.reboot', {})).toThrow(WriteRefusedError);
    expect(() => guard.rpc('printer.objects.query', { objects: {} })).not.toThrow();
  });

  it('takes a spool id only as a number', () => {
    expect(() => guard.rpc('server.spoolman.post_spool_id', { spool_id: 7 })).not.toThrow();
    expect(() => guard.rpc('server.spoolman.post_spool_id', { spool_id: '7' })).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.rpc('server.spoolman.post_spool_id', { spool_id: 0 })).toThrow(
      WriteRefusedError,
    );
  });

  it('a DELETE through the proxy is refused', () => {
    expect(() =>
      guard.rpc('server.spoolman.proxy', { request_method: 'GET', path: '/v1/spool/7' }),
    ).not.toThrow();
    expect(() =>
      guard.rpc('server.spoolman.proxy', {
        use_v2_response: true,
        request_method: 'GET',
        path: '/v1/spool',
        query: 'filament.id=3&allow_archived=false',
      }),
    ).not.toThrow();
    expect(() =>
      guard.rpc('server.spoolman.proxy', {
        request_method: 'GET',
        path: '/v1/spool/7',
        body: { remaining_weight: 1000 },
      }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.spoolman.proxy', {
        request_method: 'GET',
        path: '/v1/spool',
        query: 'filament.id=3#/v1/vendor',
      }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.spoolman.proxy', {
        request_method: 'GET',
        path: '/v1/spool?filament.id=3',
      }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.spoolman.proxy', { request_method: 'DELETE', path: '/v1/spool/7' }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.spoolman.proxy', { request_method: 'GET', path: '/v1/vendor' }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.spoolman.proxy', { request_method: 'GET', path: '/v1/spool/../vendor' }),
    ).toThrow(WriteRefusedError);
  });

  it('an upload outside gcodes is refused', () => {
    expect(() => guard.upload('plastic-barrel/wand-handles-x4.gcode', 'gcodes')).not.toThrow();
    expect(() => guard.upload('plastic-barrel/wand-handles-x4.gcode', 'config')).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.upload('wand-handles-x4.gcode', 'gcodes')).toThrow(WriteRefusedError);
    expect(() => guard.upload('plastic-barrel/../printer.cfg', 'gcodes')).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.upload('plastic-barrel/', 'gcodes')).toThrow(WriteRefusedError);
  });
});
