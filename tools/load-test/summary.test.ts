import { describe, expect, it } from 'vitest';
import { chatHours, percentile, type Sample, summarise } from './summary.ts';

const minute = 60_000;
const START = Date.parse('2026-11-30T12:00:00Z');

function sample(index: number, change: Partial<Sample> = {}): Sample {
  return {
    atMs: START + index * minute,
    loopP99Ms: 12,
    loopMaxMs: 30,
    rssBytes: 300 * 2 ** 20,
    heapUsedBytes: 120 * 2 ** 20,
    cpuSeconds: index * 6,
    groupMemoryBytes: 800 * 2 ** 20,
    ...change,
  };
}

describe('percentile', () => {
  it('takes the nearest rank', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 100)).toBe(5);
    expect(percentile([], 99)).toBeNull();
  });
});

describe('chatHours', () => {
  it('counts what each chat got in each hour, posts and edits apart', () => {
    const hours = chatHours(
      [
        { chat: 'Cat room', atMs: START + 5 * minute, kind: 'post' },
        { chat: 'Cat room', atMs: START + 10 * minute, kind: 'edit' },
        { chat: 'Cat room', atMs: START + 70 * minute, kind: 'post' },
        { chat: 'Whiskers', atMs: START + 20 * minute, kind: 'post' },
      ],
      START,
    );
    expect(hours).toEqual([
      { chat: 'Cat room', hour: 0, posts: 1, edits: 1 },
      { chat: 'Cat room', hour: 1, posts: 1, edits: 0 },
      { chat: 'Whiskers', hour: 0, posts: 1, edits: 0 },
    ]);
  });
});

describe('summarise', () => {
  it('puts each measure against its limit', () => {
    const samples = Array.from({ length: 200 }, (_, i) =>
      sample(i, i === 50 ? { loopP99Ms: 140, loopMaxMs: 400 } : {}),
    );
    samples[120] = sample(120, { rssBytes: 1.2 * 2 ** 30 });
    const summary = summarise({
      samples,
      chat: [
        ...Array.from({ length: 31 }, (_, i) => ({
          chat: 'Cat room',
          atMs: START + i * 1000,
          kind: 'post' as const,
        })),
        { chat: 'Whiskers', atMs: START, kind: 'post' },
      ],
      startMs: START,
      isDay: () => true,
      phoneInteractionMs: 150,
    });
    expect(summary.loop).toMatchObject({ worstMinuteMs: 140, minutesOver: 1, maxMs: 400 });
    expect(summary.cpu.meanCores).toBeCloseTo(0.1);
    expect(summary.memory.maxRssBytes).toBe(1.2 * 2 ** 30);
    expect(summary.limits).toEqual([
      // One minute in two hundred is under one per cent: the p99 limit holds.
      {
        name: 'event loop delay p99 under 100 ms',
        measured: '140 ms in the worst minute, 1 of 200 minutes over',
        passed: true,
      },
      { name: 'server memory under 1 GB', measured: '1229 MiB at most', passed: false },
      { name: 'farm page interaction under 200 ms on a phone', measured: '150 ms', passed: true },
      {
        name: 'no chat over 30 messages an hour by day',
        measured: '31 new messages in the busiest hour (Cat room)',
        passed: false,
      },
    ]);
  });

  it('leaves the phone limit open when the page was not measured', () => {
    const summary = summarise({
      samples: [sample(0), sample(1)],
      chat: [],
      startMs: START,
      isDay: () => false,
      phoneInteractionMs: null,
    });
    expect(summary.limits.map((limit) => limit.passed)).toEqual([true, true, null, true]);
    expect(summary.limits[3]?.measured).toBe('no new messages by day');
  });

  it('scales a run shorter than an hour to an hour, and counts new messages only', () => {
    const summary = summarise({
      samples: [sample(0), sample(15)],
      chat: [
        ...Array.from({ length: 9 }, (_, i) => ({
          chat: 'Cat room',
          atMs: START + i * minute,
          kind: 'post' as const,
        })),
        { chat: 'Cat room', atMs: START, kind: 'edit' },
      ],
      startMs: START,
      isDay: () => true,
      phoneInteractionMs: null,
    });
    expect(summary.limits[3]).toEqual({
      name: 'no chat over 30 messages an hour by day',
      measured: '36 new messages in the busiest hour (Cat room), from 9 in 15 minutes',
      passed: false,
    });
  });
});
