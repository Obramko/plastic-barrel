import { DEFAULT_QUIET_MODES, FakeClock, reportMoments } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import type { ChannelLink, LinkCache } from './links.ts';
import { type QuietReport, QuietReports, reportText } from './reports.ts';

const ZONE = 'Europe/Paris';
const NIGHTS = [1, 2, 3, 4, 5, 6, 7].map((day) => ({
  day: day as 1 | 2 | 3 | 4 | 5 | 6 | 7,
  from: '23:00',
  to: '08:00',
}));

const morning = (extra: Partial<Extract<QuietReport, { kind: 'morning' }>> = {}): QuietReport => ({
  kind: 'morning',
  finished: 0,
  failed: [],
  waitingToClear: 0,
  firstVisitAt: null,
  held: [],
  ...extra,
});

const NOW = new Date('2026-06-11T06:00:00Z');

describe('reportText', () => {
  // Review focus 3: a quiet night is one short line, not an empty template and not nothing.
  it('says a quiet night in one short line', () => {
    expect(reportText('en', ZONE, morning(), NOW)).toBe('Quiet night: nothing finished or failed.');
    expect(reportText('uk', ZONE, morning(), NOW)).toBe(
      'Тиха ніч: нічого не завершилося, нічого не зірвалося.',
    );
    const waiting = reportText('en', ZONE, morning({ waitingToClear: 2 }), NOW);
    expect(waiting).toBe('Quiet night: nothing finished or failed. 2 plates wait to be cleared.');
    expect(waiting.split('\n')).toHaveLength(1);
  });

  it('counts the night, names the failures and says what waits', () => {
    const text = reportText(
      'en',
      ZONE,
      morning({
        finished: 7,
        failed: [{ name: 'Whiskers-37', reason: null, detail: 'detached from the bed' }],
        waitingToClear: 8,
        firstVisitAt: '2026-06-11T07:30:00.000Z',
      }),
      NOW,
    );
    expect(text).toBe(
      'Overnight: 7 finished, 1 failed (Whiskers-37: detached from the bed).\n' +
        '8 plates wait to be cleared. First visit at 09:30.',
    );
  });

  it('lists what the quiet hours held for the report', () => {
    const text = reportText(
      'uk',
      ZONE,
      morning({
        held: [
          {
            kind: 'printer_offline',
            printerName: 'Tom-3',
            reason: null,
            detail: null,
            createdAt: '2026-06-11T01:00:00.000Z',
          },
        ],
        waitingToClear: 1,
      }),
      NOW,
    );
    expect(text.split('\n').slice(0, 3)).toEqual([
      'За ніч: завершено 0, не вдалося 0.',
      'Чекає на зняття: 1 плита.',
      'Відкладено до цього звіту:',
    ]);
    expect(text.split('\n')).toHaveLength(4);
  });

  it('tells the evening what prints, what stands until morning and what is free', () => {
    const evening: QuietReport = {
      kind: 'evening',
      morningAt: '2026-06-11T06:00:00.000Z',
      through: [{ name: 'Whiskers-2', endsAt: '2026-06-11T09:00:00.000Z' }],
      beforeMorning: [{ name: 'Mittens-1', endsAt: '2026-06-10T23:10:00.000Z' }],
      free: ['Tom-3', 'Felix-5'],
    };
    const at = new Date('2026-06-10T21:00:00Z');
    expect(reportText('en', ZONE, evening, at)).toBe(
      'Printing through the night: Whiskers-2 (until 11 Jun, 11:00).\n' +
        'Done before 11 Jun, 08:00, standing until then: Mittens-1 (11 Jun, 01:10).\n' +
        'Free with nothing to do: Tom-3, Felix-5.',
    );
    expect(
      reportText('en', ZONE, { ...evening, through: [], beforeMorning: [], free: [] }, at),
    ).toBe('Quiet evening: nothing prints tonight and no printer is free.');
  });
});

describe('QuietReports', () => {
  // Review focus 4: 23:00–08:00 on the night summer time ends sends the morning report once, at
  // 08:00 local time.
  it('sends the morning report once at 08:00 local on the night the clocks change', async () => {
    const clock = new FakeClock(new Date('2026-10-24T18:00:00Z'));
    const taken = new Set<string>();
    const asked: string[] = [];
    const sent: Array<{ text: string; at: string }> = [];
    const link = (): ChannelLink =>
      ({
        address: '-4004',
        userId: 'u-ann',
        permissions: ['notifications.view'],
        chatKind: 'group',
        notify: true,
        language: 'en',
        timeZone: ZONE,
        quiet: {
          stretches: [],
          dangerRings: true,
          modes: { ...DEFAULT_QUIET_MODES },
          // What the server lists: the reports due from two hours ago to two days ahead.
          reports: reportMoments(
            NIGHTS,
            ZONE,
            new Date(clock.now().getTime() - 2 * 3_600_000),
            new Date(clock.now().getTime() + 48 * 3_600_000),
            ['morning'],
          ).map((moment) => ({ kind: moment.kind, at: moment.at, ...moment.stretch })),
        },
      }) as unknown as ChannelLink;
    const client = {
      POST: async (_path: string, options: { body: { kind: string; at: string } }) => {
        const key = `${options.body.kind}/${options.body.at}`;
        asked.push(key);
        if (taken.has(key)) return { data: undefined, response: { status: 409 } };
        taken.add(key);
        return { data: morning(), response: { status: 200 } };
      },
    };
    const reports = new QuietReports({
      client: client as never,
      links: { all: async () => [link()] } as unknown as LinkCache,
      channel: 'telegram',
      clock,
      send: async (_link, text) => {
        sent.push({ text, at: clock.now().toISOString() });
      },
    });
    // Every minute from Saturday evening to Sunday noon, through the hour that repeats.
    while (clock.now() < new Date('2026-10-25T11:00:00Z')) {
      await reports.tick();
      clock.advance(60_000);
    }
    expect(sent).toEqual([
      { text: 'Quiet night: nothing finished or failed.', at: '2026-10-25T07:00:00.000Z' },
    ]);
    expect(asked).toEqual(['morning/2026-10-25T07:00:00.000Z']);
  });
});
