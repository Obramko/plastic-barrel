import { describe, expect, it } from 'vitest';
import { at, H, input, printer, queue, row } from './fixtures.ts';
import { walkFrom } from './walk.ts';

/** 24 November 2026 is a Tuesday. */
describe('days of the week and a window on a queue (rethink spec 6.6)', () => {
  const whiskers = printer('Whiskers', { queueIds: ['Weekend', 'The rest'] });
  const rest = queue('The rest', [row('The rest', ['Feather clips x24'], 24)]);
  const walk = (now: Date, change: Parameters<typeof queue>[2]) =>
    walkFrom(
      whiskers,
      input(now, [whiskers], [queue('Weekend', [row('Weekend', ['Post base'], 1)], change), rest]),
      new Map(),
    );

  it('a print that starts and ends on the ticked days passes; one that runs into an unticked day does not', () => {
    // Saturday 28 November 08:00: 14 hours end Saturday 22:00.
    expect(walk(at('08:00', 4), { days: [6, 7] }).queueId).toBe('Weekend');
    // Friday 27 November 22:00: it starts on a Friday.
    expect(walk(at('22:00', 3), { days: [6, 7] })).toMatchObject({
      queueId: 'The rest',
      passedOver: [{ queueId: 'Weekend', why: 'conditions' }],
    });
    // Sunday 29 November 20:00: it runs into Monday.
    expect(walk(at('20:00', 5), { days: [6, 7] }).queueId).toBe('The rest');
    // Saturday 20:00 into Sunday: both ticked.
    expect(walk(at('20:00', 4), { days: [6, 7] }).queueId).toBe('Weekend');
  });

  it('the whole print lies inside the window, either side of which may be open', () => {
    const from = at('08:00');
    const to = at('20:00', 1);
    expect(walk(at('08:00'), { from, to }).queueId).toBe('Weekend');
    // 14 hours from 07:00 start before the window opens.
    expect(walk(at('07:00'), { from, to }).queueId).toBe('The rest');
    // 14 hours from 08:00 the next day end after it closes.
    expect(walk(at('08:00', 1), { from, to }).queueId).toBe('The rest');
    expect(walk(at('08:00', 1), { from }).queueId).toBe('Weekend');
    expect(
      walk(at('06:00', 1), { to: new Date(at('06:00', 1).getTime() + 14 * H * 1000) }).queueId,
    ).toBe('Weekend');
  });
});
