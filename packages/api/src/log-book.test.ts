import { describe, expect, it } from 'vitest';
import { LogBook } from './log-book.ts';

const KEY = Buffer.from('a key for tests only, thirty-two');
const T0 = Date.UTC(2026, 10, 15, 9, 0, 0);

function fakeClock(start = T0) {
  let now = start;
  return {
    clock: { now: () => new Date(now) },
    advance(ms: number) {
      now += ms;
    },
  };
}

function book(options: Partial<ConstructorParameters<typeof LogBook>[0]> = {}) {
  const time = fakeClock();
  const log = new LogBook({ clock: time.clock, chatKey: KEY, ...options });
  return { log, time };
}

function lines(text: string): Array<Record<string, unknown>> {
  return text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const pino = (fields: Record<string, unknown>) =>
  `${JSON.stringify({ level: 30, time: T0, pid: 1, hostname: 'tiger-box', ...fields })}\n`;

describe('LogBook categories', () => {
  it('starts with every category off and ignores writes for one that is off', () => {
    const { log } = book();
    expect(log.categories()).toEqual([]);
    expect(log.on('scheduler')).toBe(false);
    log.write('scheduler', 'A decision run', { printerId: 'p-1' });
    expect(log.size()).toBe(0);
  });

  it('keeps a debug entry with its time, category and cleaned fields once on', () => {
    const { log } = book();
    log.setCategories(['printer-link', 'scheduler', 'scheduler']);
    expect(log.categories()).toEqual(['printer-link', 'scheduler']);
    log.write('printer-link', 'Connecting', { printerId: 'p-1', apiKey: 'k' });
    const [header, entry] = lines(log.export({ people: 'shown', known: [], header: {} }));
    expect(header?.type).toBe('header');
    expect(entry).toEqual({
      time: '2026-11-15T09:00:00.000Z',
      level: 'debug',
      category: 'printer-link',
      msg: 'Connecting',
      printerId: 'p-1',
      apiKey: '[redacted]',
    });
  });

  it('refuses a category it does not know', () => {
    const { log } = book();
    expect(() => log.setCategories(['purring' as never])).toThrow(/purring/);
  });
});

describe('LogBook server lines', () => {
  it('keeps the server log at info and above, cleaned, with the time of the line', () => {
    const { log } = book();
    const out: string[] = [];
    const stream = log.stream({ write: (line: string) => out.push(line) });
    stream.write(pino({ level: 20, msg: 'debug noise' }));
    stream.write(pino({ level: 40, time: T0 + 5, msg: 'Camera light failed', token: 'abc' }));
    expect(out).toHaveLength(2);
    const [, entry] = lines(log.export({ people: 'shown', known: [], header: {} }));
    expect(entry).toEqual({
      time: '2026-11-15T09:00:00.005Z',
      level: 'warn',
      category: 'server',
      msg: 'Camera light failed',
      token: '[redacted]',
    });
  });

  it('keeps request lines only while requests are on', () => {
    const { log } = book();
    const stream = log.stream({ write: () => true });
    const request = pino({
      reqId: 'req-1',
      req: { method: 'GET', url: '/api/printers?token=abc' },
      msg: 'incoming request',
    });
    const done = pino({
      reqId: 'req-1',
      res: { statusCode: 200 },
      responseTime: 3.5,
      msg: 'request completed',
    });
    stream.write(request);
    stream.write(done);
    expect(log.size()).toBe(0);
    log.setCategories(['requests']);
    stream.write(request);
    stream.write(done);
    const entries = lines(log.export({ people: 'shown', known: [], header: {} })).slice(1);
    expect(entries.map((entry) => [entry.category, entry.level, entry.msg])).toEqual([
      ['requests', 'debug', 'incoming request'],
      ['requests', 'debug', 'request completed'],
    ]);
    expect(entries[0]?.req).toEqual({ method: 'GET', url: '/api/printers?token=[redacted]' });
  });

  it('passes a line that is not JSON through and keeps it as a message', () => {
    const { log } = book();
    const out: string[] = [];
    log.stream({ write: (line: string) => out.push(line) }).write('plain words\n');
    expect(out).toEqual(['plain words\n']);
    const [, entry] = lines(log.export({ people: 'shown', known: [], header: {} }));
    expect(entry?.msg).toBe('plain words');
    expect(entry?.category).toBe('server');
  });
});

describe('LogBook bounds', () => {
  it('drops the oldest entries past the entry limit and counts them', () => {
    const { log, time } = book({ maxEntries: 3 });
    log.setCategories(['uploads']);
    for (let index = 0; index < 5; index++) {
      log.write('uploads', `part ${index}`);
      time.advance(1000);
    }
    expect(log.size()).toBe(3);
    const [header, ...entries] = lines(log.export({ people: 'shown', known: [], header: {} }));
    expect(entries.map((entry) => entry.msg)).toEqual(['part 2', 'part 3', 'part 4']);
    expect(header).toMatchObject({
      entries: 3,
      dropped: 2,
      from: '2026-11-15T09:00:02.000Z',
      to: '2026-11-15T09:00:04.000Z',
    });
  });

  it('drops the oldest entries past the byte limit', () => {
    const { log } = book({ maxBytes: 600 });
    log.setCategories(['lights']);
    for (let index = 0; index < 10; index++) log.write('lights', 'x'.repeat(100), { index });
    expect(log.bytes()).toBeLessThanOrEqual(600);
    expect(log.size()).toBeGreaterThan(0);
    expect(log.size()).toBeLessThan(10);
  });
});

describe('LogBook export', () => {
  it('writes a header with what the caller adds, the categories and the range', () => {
    const { log } = book();
    log.setCategories(['scheduler']);
    log.write('scheduler', 'A decision run');
    const [header] = lines(
      log.export({ people: 'hidden', known: [], header: { version: '0.0.0', commit: null } }),
    );
    expect(header).toEqual({
      type: 'header',
      version: '0.0.0',
      commit: null,
      exportedAt: '2026-11-15T09:00:00.000Z',
      people: 'hidden',
      categories: ['scheduler'],
      from: '2026-11-15T09:00:00.000Z',
      to: '2026-11-15T09:00:00.000Z',
      entries: 1,
      dropped: 0,
      limits: { entries: 20_000, bytes: 16 * 1024 * 1024 },
    });
  });

  it('hides names and addresses when asked, and only in the export', () => {
    const { log } = book();
    log.setCategories(['printer-link']);
    log.write('printer-link', 'Socket lost on Mittens', {
      printerId: 'p-1',
      baseUrl: 'http://10.0.0.7:7125',
    });
    const known = [{ text: 'Mittens', as: 'printer p-1' }];
    const [, hidden] = lines(log.export({ people: 'hidden', known, header: {} }));
    expect(hidden).toMatchObject({ msg: 'Socket lost on printer p-1', baseUrl: '[address]' });
    const [, shown] = lines(log.export({ people: 'shown', known, header: {} }));
    expect(shown).toMatchObject({
      msg: 'Socket lost on Mittens',
      baseUrl: 'http://10.0.0.7:7125',
    });
  });

  it('keeps the order entries came in', () => {
    const { log, time } = book();
    log.setCategories(['printer-state']);
    const stream = log.stream({ write: () => true });
    log.write('printer-state', 'online, Klipper not known');
    time.advance(10);
    stream.write(pino({ time: T0 + 10, msg: 'A printer confirmed a start' }));
    time.advance(10);
    log.write('printer-state', 'check latched: reconnected');
    const entries = lines(log.export({ people: 'shown', known: [], header: {} })).slice(1);
    expect(entries.map((entry) => entry.msg)).toEqual([
      'online, Klipper not known',
      'A printer confirmed a start',
      'check latched: reconnected',
    ]);
  });
});
