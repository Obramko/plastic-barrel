import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { VisitPlan } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { visitPlan } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { NextVisit } from './NextVisitPanel.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));
const NOW = '2026-10-26T23:43:00.000Z';

function ready(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
    name: `Kitten ${i + 1}`,
    readyAt: NOW,
  }));
}

async function show(plan: VisitPlan) {
  renderInApp(<NextVisit plan={plan} now={clock.now()} />, { clock });
  return screen.findByRole('region', { name: /Next visit|Наступний обхід/ });
}

describe('NextVisit', () => {
  it('says now when printers are waiting, and what comes after', async () => {
    const panel = await show(
      visitPlan({
        next: { at: NOW, printers: ready(2) },
        after: {
          at: '2026-10-26T23:52:00.000Z',
          printers: [{ id: 'p', name: 'Patches', readyAt: '2026-10-26T23:52:00.000Z' }],
        },
      }),
    );
    expect(panel).toHaveTextContent('Now');
    expect(panel).toHaveTextContent('2 printers are waiting for you');
    expect(panel).toHaveTextContent('Kitten 1');
    expect(panel).toHaveTextContent('Kitten 2');
    expect(panel).toHaveTextContent('Then Patches finishes at 23:52, in 9 min');
  });

  it('gives the time and how long until a later visit', async () => {
    const panel = await show(
      visitPlan({
        next: {
          at: '2026-10-27T01:58:00.000Z',
          printers: [
            { id: 'a', name: 'Pumpkin', readyAt: '2026-10-27T01:48:00.000Z' },
            { id: 'b', name: 'Tiger', readyAt: '2026-10-27T01:58:00.000Z' },
          ],
        },
      }),
    );
    expect(panel).toHaveTextContent('01:58');
    expect(panel).toHaveTextContent('in 2 h 15 min');
    expect(panel).toHaveTextContent('2 printers will need you');
    expect(panel).toHaveTextContent('Pumpkin');
    expect(panel).not.toHaveTextContent('Then');
  });

  it('says how many printers already wait for a later visit', async () => {
    const panel = await show(
      visitPlan({
        next: {
          at: '2026-10-26T23:55:00.000Z',
          printers: [
            ...ready(2),
            { id: 'p', name: 'Patches', readyAt: '2026-10-26T23:55:00.000Z' },
          ],
        },
      }),
    );
    expect(panel).toHaveTextContent('23:55');
    expect(panel).toHaveTextContent('3 printers will need you');
    expect(panel).toHaveTextContent('2 are already waiting');
  });

  it('says so when nothing is due', async () => {
    const panel = await show(visitPlan());
    expect(panel).toHaveTextContent('Nothing to do');
  });

  it.each([
    [1, '1 принтер чекає на вас'],
    [4, '4 принтери чекають на вас'],
    [5, '5 принтерів чекають на вас'],
    [11, '11 принтерів чекають на вас'],
    [22, '22 принтери чекають на вас'],
  ])('uses the Ukrainian plural for %i waiting printers', async (count, text) => {
    activateLocale('uk');
    const panel = await show(visitPlan({ next: { at: NOW, printers: ready(count) } }));
    expect(panel).toHaveTextContent('Зараз');
    expect(panel).toHaveTextContent(text);
  });

  it('writes the time until a visit in Ukrainian', async () => {
    activateLocale('uk');
    const panel = await show(
      visitPlan({
        next: {
          at: '2026-10-26T23:52:00.000Z',
          printers: [{ id: 'p', name: 'Patches', readyAt: '2026-10-26T23:52:00.000Z' }],
        },
      }),
    );
    expect(panel).toHaveTextContent('за 9 хв');
  });
});
