import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { RoundForecast } from '../../app/rounds.ts';
import { FARM_LOCATION, fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { NextRounds } from './NextRound.tsx';

const clock = new FakeClock(TEST_NOW);
const at = (minutes: number) => new Date(TEST_NOW.getTime() + minutes * 60_000).toISOString();

const cats = ['Luna', 'Mittens', 'Socks', 'Tiger'].map((name, index) =>
  printer({ id: `00000000-0000-4000-8000-00000000000${index + 1}`, name }),
);
const TABBY = '00000000-0000-4000-8000-0000000000aa';
const PEPPER = '00000000-0000-4000-8000-0000000000ab';

function forecast(overrides: Partial<RoundForecast> = {}): RoundForecast {
  return {
    locations: [
      {
        locationId: FARM_LOCATION.id,
        rounds: [
          {
            locationId: FARM_LOCATION.id,
            at: at(17),
            latestAt: at(30),
            userIds: [TABBY, PEPPER],
            printers: cats.map((cat, index) => ({
              printerId: cat.id,
              readyAt: at(index * 5),
              action: index === 2 ? 'spool_change' : 'clear',
              doneAt: at(20 + index),
              likelyNext: null,
            })),
          },
          {
            locationId: FARM_LOCATION.id,
            at: at(107),
            latestAt: at(120),
            userIds: [TABBY],
            printers: [],
          },
        ],
      },
    ],
    advice: {
      [cats[2]?.id ?? '']: { advice: 'change_now', idleS: 0, runoutAt: at(107) },
    },
    onHold: false,
    computedAt: TEST_NOW.toISOString(),
    ...overrides,
  };
}

function serve(rounds: RoundForecast, hold: unknown = null) {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ id: TABBY, username: 'tabby' }) };
    if (path === '/api/rounds') return { status: 200, body: rounds };
    if (path === '/api/printers') return { status: 200, body: cats };
    if (path === '/api/locations') {
      return {
        status: 200,
        body: [
          {
            ...FARM_LOCATION,
            timeZone: null,
            isDefault: true,
            sort: 0,
            lastVisitAt: null,
            powerSourceId: null,
          },
        ],
      };
    }
    if (path === '/api/presence') {
      return {
        status: 200,
        body: [
          { userId: TABBY, username: 'tabby', from: at(0), to: at(600) },
          { userId: PEPPER, username: 'pepper', from: at(0), to: at(600) },
        ],
      };
    }
    if (path === '/api/hold') return { status: 200, body: { hold } };
    return { status: 404 };
  });
}

afterEach(() => localStorage.clear());

describe('the next round', () => {
  it('shows the round with the printers in walk order and the people', async () => {
    renderInApp(<NextRounds />, { clock, fetch: serve(forecast()) });
    const card = await screen.findByRole('region', { name: 'Next round' });
    expect(await within(card).findByText('tabby, pepper')).toBeInTheDocument();
    expect(within(card).getByText('00:00')).toBeInTheDocument();
    const rows = within(card).getAllByRole('listitem');
    expect(rows.map((row) => within(row).getAllByText(/./)[1]?.textContent)).toEqual([
      'Luna',
      'Mittens',
      'Socks',
      'Tiger',
    ]);
    expect(within(rows[2] as HTMLElement).getByText('Change spool')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText(/Change the spool now/)).toBeInTheDocument();
    expect(within(card).getByText(/The round after that: 01:30, tabby/)).toBeInTheDocument();
  });

  it('folds and remembers it in the browser', async () => {
    const user = userEvent.setup();
    const first = renderInApp(<NextRounds />, { clock, fetch: serve(forecast()) });
    const card = await screen.findByRole('region', { name: 'Next round' });
    await user.click(await within(card).findByRole('button', { name: 'Hide' }));
    expect(within(card).queryByText('Luna')).toBeNull();
    first.unmount();
    renderInApp(<NextRounds />, { clock, fetch: serve(forecast()) });
    const again = await screen.findByRole('region', { name: 'Next round' });
    expect(await within(again).findByRole('button', { name: 'Show' })).toBeInTheDocument();
  });

  it('says nobody is called during a clearing hold', async () => {
    renderInApp(<NextRounds />, {
      clock,
      fetch: serve(forecast({ onHold: true }), {
        note: 'visitors',
        endsAt: at(60),
        setBy: 'tabby',
        announce: { recipients: 'nobody', groupChats: false },
      }),
    });
    expect(await screen.findByText('Nobody is called to the farm until 00:43')).toBeInTheDocument();
  });

  it('says when a location has no rounds and links to its staffed hours', async () => {
    renderInApp(<NextRounds />, {
      clock,
      fetch: serve(forecast({ locations: [{ locationId: FARM_LOCATION.id, rounds: [] }] })),
    });
    expect(await screen.findByText('No rounds planned')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Set staffed hours' })).toHaveAttribute(
      'href',
      '/settings?tab=locations',
    );
  });
});
