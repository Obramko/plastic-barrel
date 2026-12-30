import type { FarmNotification } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { closing, pathOf, timeToGo, wordsOf } from './text.ts';

const base: FarmNotification = {
  id: '00000000-0000-4000-8000-0000000000aa',
  kind: 'print_paused',
  printerId: 'mittens-id',
  printerName: 'Mittens',
  reason: 'runout',
  hold: null,
  bed: null,
  blockId: null,
  recipientIds: null,
  toGroupChats: true,
  toPrivateChats: true,
  createdAt: new Date('2026-12-22T09:00:00Z'),
  closedAt: null,
  closedReason: null,
  shelf: 'now',
};

describe('the words of a push', () => {
  it('has the printer as its title and what happened under it, in the person’s language', () => {
    expect(wordsOf('en', base)).toMatchObject({ title: 'Mittens' });
    expect(wordsOf('en', base).body).toMatch(/^Print paused, /);
    expect(wordsOf('uk', base).body).toMatch(/^Друк на паузі, /);
  });

  it('names the tool a runout question is about on a printer that keeps a spool per tool', () => {
    const asked = { ...base, kind: 'spool_replaced_question' as const, reason: '57', detail: 'T1' };
    expect(wordsOf('en', asked)).toEqual({
      title: 'Mittens T1',
      body: 'The print went on after a runout. Spool replaced?',
    });
    expect(wordsOf('en', { ...asked, detail: null }).title).toBe('Mittens');
  });

  it('says until when a printer whose spool runs out waits, by the person’s clock', () => {
    const change = {
      ...base,
      kind: 'spool_change_now' as const,
      reason: null,
      detail: '2026-12-23T00:40:00.000Z 2026-12-23T08:00:00.000Z',
    };
    expect(wordsOf('en', change, 'UTC')).toEqual({
      title: 'Mittens',
      body: 'Change the spool now. It runs out around 00:40, and the printer waits until 08:00.',
    });
  });

  it('leaves out Klipper’s words, names of people, notes and files', () => {
    const said = [
      { ...base, kind: 'print_failed' as const, reason: null, detail: "Lost MCU 'whisker'" },
      {
        ...base,
        kind: 'print_block_set' as const,
        printerId: null,
        printerName: '',
        reason: 'whisker repairs',
        hold: { by: 'whisker', note: 'whisker', endsAt: null },
      },
      {
        ...base,
        kind: 'clearing_hold_set' as const,
        printerId: null,
        printerName: '',
        reason: null,
        hold: { by: 'whisker', note: 'whisker', endsAt: null },
      },
      {
        ...base,
        kind: 'scheduler_mode_changed' as const,
        printerId: null,
        printerName: '',
        reason: 'on',
        hold: { by: 'whisker', note: '', endsAt: null },
      },
      {
        ...base,
        kind: 'one_off_waiting' as const,
        printerId: null,
        printerName: '',
        reason: null,
        upload: { uploadId: 'u1', fileName: 'whisker.gcode' } as FarmNotification['upload'],
      },
    ].map((notification) => wordsOf('en', notification as FarmNotification));
    for (const { title, body } of said) {
      expect(`${title} ${body}`).not.toContain('whisker');
      expect(body.trim()).not.toBe('');
    }
    expect(said[0]).toEqual({ title: 'Mittens', body: 'Print failed' });
  });

  it('names the printers of an outage', () => {
    const outage = {
      ...base,
      kind: 'printers_unreachable' as const,
      printerId: null,
      printerName: 'Cat house',
      reason: null,
      detail: 'Mittens, Socks',
    };
    expect(wordsOf('en', outage)).toMatchObject({ title: 'Cat house' });
    expect(wordsOf('en', outage).body).toContain('Mittens, Socks');
  });

  it('says why a notification closed', () => {
    const closed = { ...base, closedAt: new Date(), closedReason: 'resumed' as const };
    expect(closing('en', closed)).toMatchObject({
      type: 'close',
      tags: [base.id],
      title: 'Mittens',
    });
    expect(closing('en', closed).body).toMatch(/✓ print resumed$/);
  });

  it('opens the page the notification is about', () => {
    expect(pathOf(base, true)).toBe('/printers/mittens-id');
    expect(pathOf(base, false)).toBe('/notifications');
    expect(pathOf({ ...base, printerId: null }, true)).toBe('/notifications');
    const upload = { uploadId: 'u1' } as FarmNotification['upload'];
    expect(pathOf({ ...base, kind: 'one_off_waiting', upload: upload ?? null }, true)).toBe(
      '/plates?printOnce=u1',
    );
  });

  it('calls to a visit by its printers, with the location when there are several', () => {
    const visit = { tag: 'visit', printers: ['Mittens', 'Socks'], location: null, silent: false };
    expect(timeToGo('en', visit)).toMatchObject({ title: 'Time to go', body: 'Mittens, Socks' });
    expect(timeToGo('uk', { ...visit, location: 'Котячий дім' })).toMatchObject({
      title: 'Час іти',
      body: 'Котячий дім: Mittens, Socks',
    });
  });
});
