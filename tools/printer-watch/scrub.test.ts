import { describe, expect, it } from 'vitest';
import { fixtureFromRecording, scrubRecording } from './scrub.ts';

describe('scrubRecording', () => {
  const replacements = new Map([
    ['printer-one.example.net', 'mittens.local'],
    ['secret-part.gcode', 'cat-wand-handle.gcode'],
  ]);

  it('replaces hosts and file names', () => {
    const [line] = scrubRecording(
      [
        '{"method":"x","params":[{"print_stats":{"filename":"secret-part.gcode"}},"http://printer-one.example.net"]}',
      ],
      replacements,
    );
    expect(line).toContain('cat-wand-handle.gcode');
    expect(line).toContain('mittens.local');
    expect(line).not.toContain('secret-part');
  });

  it('masks IPv4 addresses', () => {
    const [line] = scrubRecording(['{"ip":"192.0.2.17","other":"10.1.2.3"}'], new Map());
    expect(line).toBe('{"ip":"203.0.113.1","other":"203.0.113.1"}');
  });

  it('drops credential fields', () => {
    const [line] = scrubRecording(
      ['{"params":{"api_key":"k","access_token":"t","client_name":"c"}}'],
      new Map(),
    );
    expect(JSON.parse(line ?? '')).toEqual({ params: { client_name: 'c' } });
  });

  it('leaves unrelated text alone', () => {
    expect(scrubRecording(['{"heater_bed":{"temperature":60.1}}'], replacements)).toEqual([
      '{"heater_bed":{"temperature":60.1}}',
    ]);
  });
});

describe('fixtureFromRecording', () => {
  it('keeps only status traffic and replaces every free-text field', () => {
    const lines = [
      '{"jsonrpc":"2.0","id":1,"result":{"connection_id":5}}',
      '{"jsonrpc":"2.0","id":4,"result":{"eventtime":1,"status":{"print_stats":{"state":"printing","filename":"private/part.gcode","message":"x"},"display_status":{"message":"Hi there"},"webhooks":{"state":"ready","state_message":"Printer is ready at /home/someone"},"heater_bed":{"temperature":60,"target":60,"power":0.4}}}}',
      '{"jsonrpc":"2.0","method":"notify_proc_stat_update","params":[{"cpu":1}]}',
      '{"jsonrpc":"2.0","method":"notify_gcode_response","params":["// private macro text"]}',
      '{"jsonrpc":"2.0","method":"notify_status_update","params":[{"print_stats":{"filename":"private/other.gcode"}},2]}',
      '{"jsonrpc":"2.0","method":"notify_klippy_ready","params":[]}',
    ];
    const fixture = fixtureFromRecording(lines).map((line) => JSON.parse(line));
    expect(fixture).toEqual([
      {
        type: 'status',
        status: {
          print_stats: { state: 'printing', filename: 'cat-file-1.gcode', message: '' },
          display_status: { message: null },
          webhooks: { state: 'ready', state_message: '' },
          heater_bed: { temperature: 60, target: 60, power: 0.4 },
        },
      },
      { type: 'update', status: { print_stats: { filename: 'cat-file-2.gcode' } } },
      { type: 'notify', method: 'notify_klippy_ready' },
    ]);
  });
});
