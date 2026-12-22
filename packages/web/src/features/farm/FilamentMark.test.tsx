import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { FilamentMark, FilamentMarkButton } from './FilamentMark.tsx';

const clock = new FakeClock(TEST_NOW);
type Sensor = PrinterView['snapshot']['filamentSensors'][number];
const LOADED: Sensor = { name: 'runout', kind: 'switch', enabled: true, filamentDetected: true };
const EMPTY: Sensor = { ...LOADED, filamentDetected: false };
const HEAD = { spool: null, untracked: null, untrackedLast: null, empty: null };

function withSensors(sensors: Sensor[], overrides: Partial<PrinterView> = {}): PrinterView {
  const base = printer(overrides);
  return { ...base, snapshot: { ...base.snapshot, filamentSensors: sensors } };
}

/** Tiger with filament on T0 and none on T1. */
const tiger = withSensors(
  [
    { ...LOADED, name: 'left' },
    { ...EMPTY, name: 'right' },
  ],
  {
    name: 'Tiger',
    tools: [
      { ...HEAD, tool: 0 },
      { ...HEAD, tool: 1 },
    ],
    sensorTools: { left: 0, right: 1 },
  },
);

const signs = () => [...document.querySelectorAll('[data-filament]')] as HTMLElement[];

describe('FilamentMark', () => {
  it('shows nothing for a printer without a sensor', async () => {
    renderInApp(
      <>
        <FilamentMark printer={printer()} />
        <p>rendered</p>
      </>,
      { clock },
    );
    await screen.findByText('rendered');
    expect(signs()).toHaveLength(0);
  });

  it.each([
    ['loaded', withSensors([LOADED]), 'Filament present', 'text-done'],
    ['empty', withSensors([EMPTY], { mode: 'manual' }), 'No filament', 'text-muted'],
    ['needed', withSensors([EMPTY]), 'No filament, load some to print', 'text-check'],
    [
      'off',
      withSensors([{ ...EMPTY, enabled: false }]),
      'Filament sensor off in Klipper',
      'text-faint',
    ],
  ])('says %s in a colour, a shape and words', async (state, view, words, tone) => {
    renderInApp(<FilamentMark printer={view} />, { clock });
    const mark = await screen.findByTitle(words);
    expect(within(mark).getByText(words)).toHaveClass('sr-only');
    const [sign] = signs();
    expect(sign).toHaveAttribute('data-filament', state);
    expect(sign).toHaveClass(tone);
  });

  it('draws every state in a shape of its own', async () => {
    const views = [
      withSensors([LOADED]),
      withSensors([EMPTY], { mode: 'manual' }),
      withSensors([EMPTY]),
      withSensors([{ ...EMPTY, enabled: false }]),
      { ...withSensors([EMPTY]), snapshot: { ...withSensors([EMPTY]).snapshot, klippy: null } },
    ];
    renderInApp(
      views.map((view, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
        <FilamentMark key={index} printer={view} />
      )),
      { clock },
    );
    await screen.findByTitle('Filament present');
    const shapes = signs().map((sign) => sign.querySelector('svg')?.innerHTML);
    expect(new Set(shapes).size).toBe(views.length);
  });

  it('names the head beside each sign of a printer with several', async () => {
    renderInApp(<FilamentMark printer={tiger} />, { clock });
    await screen.findByTitle('T0: Filament present; T1: No filament');
    expect(signs().map((sign) => sign.textContent)).toEqual(['T0', 'T1']);
  });

  it('keeps to one head when asked', async () => {
    renderInApp(<FilamentMark printer={tiger} tool={1} />, { clock });
    expect(await screen.findByTitle('T1: No filament')).toBeInTheDocument();
    expect(signs()).toHaveLength(1);
  });
});

describe('FilamentMark of several heads where there is little room', () => {
  const bothLoaded = {
    ...tiger,
    snapshot: {
      ...tiger.snapshot,
      filamentSensors: [
        { ...LOADED, name: 'left' },
        { ...LOADED, name: 'right' },
      ],
    },
  };

  it('keeps the sign a person has to see to, with its head, and says both in words', async () => {
    renderInApp(<FilamentMark printer={tiger} heads="worst" />, { clock });
    await screen.findByTitle('T0: Filament present; T1: No filament');
    expect(signs().map((sign) => sign.textContent)).toEqual(['T1']);
  });

  it('needs no head beside one sign that holds for all of them', async () => {
    renderInApp(<FilamentMark printer={bothLoaded} heads="worst" />, { clock });
    await screen.findByTitle('T0: Filament present; T1: Filament present');
    expect(signs().map((sign) => sign.textContent)).toEqual(['']);
  });

  it('folds to that sign only while its line is narrow', async () => {
    renderInApp(<FilamentMark printer={tiger} heads="fold" />, { clock });
    await screen.findByTitle('T0: Filament present; T1: No filament');
    const [t0, t1] = signs();
    expect(t0?.className).toContain('/name:hidden');
    expect(t1?.className).not.toContain('/name:hidden');
  });
});

describe('FilamentMarkButton', () => {
  it('explains itself on a tap, with the printer’s own name of each sensor', async () => {
    renderInApp(<FilamentMarkButton printer={tiger} />, { clock });
    await userEvent.click(await screen.findByRole('button', { name: /T1: No filament/ }));
    const rows = within(await screen.findByRole('dialog')).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'T0Filament presentleft',
      'T1No filamentright',
    ]);
  });

  it('shows no button for a printer without a sensor', async () => {
    renderInApp(
      <>
        <FilamentMarkButton printer={printer()} />
        <p>rendered</p>
      </>,
      { clock },
    );
    await screen.findByText('rendered');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
