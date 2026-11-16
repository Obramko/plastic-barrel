import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ModeMark, modeMark } from './ModeMark.tsx';

const clock = new FakeClock(TEST_NOW);

describe('modeMark (scheduler switch spec 6.1)', () => {
  it.each([
    ['on', 'auto', 'auto'],
    ['shadow', 'auto', 'shadow'],
    ['on', 'manual', 'manual'],
    ['shadow', 'manual', 'manual'],
    ['on', 'out_of_service', null],
    ['shadow', 'out_of_service', null],
    ['off', 'auto', null],
    ['off', 'manual', null],
    [undefined, 'manual', null],
  ] as const)('scheduler %s, printer %s: %s', (scheduler, printerMode, expected) => {
    expect(modeMark(scheduler, printerMode)).toBe(expected);
  });
});

describe('ModeMark', () => {
  beforeEach(() => activateLocale('en'));

  function show(mode: string, of: PrinterView) {
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/scheduler/mode') {
        return { status: 200, body: { mode, changedAt: null, changedBy: null } };
      }
      return { status: 404 };
    });
    renderInApp(<ModeMark printer={of} />, { clock, fetch });
    return fetch;
  }

  it.each([
    ['on', 'auto', 'Auto: the farm starts prints here by itself', 'text-done'],
    ['shadow', 'auto', 'Shadow: the farm suggests a plate, a person starts it', 'text-muted'],
    ['on', 'manual', 'Manual: the scheduler leaves this printer alone', 'text-check'],
  ] as const)(
    'scheduler %s, printer %s: says "%s" in %s',
    async (mode, printerMode, words, tone) => {
      show(mode, printer({ mode: printerMode }));
      const mark = await screen.findByTitle(words);
      expect(mark).toHaveClass(tone);
      expect(mark).toHaveTextContent(words);
    },
  );

  it('shows nothing with the scheduler off', async () => {
    const fetch = show('off', printer({ mode: 'manual' }));
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/scheduler/mode')).toBe(true),
    );
    expect(screen.queryByTitle(/Manual/)).not.toBeInTheDocument();
  });

  it('reads Ukrainian', async () => {
    activateLocale('uk');
    show('shadow', printer({ mode: 'auto' }));
    expect(
      await screen.findByTitle('Тіньовий: ферма підказує плиту, стартує людина'),
    ).toBeInTheDocument();
  });
});
