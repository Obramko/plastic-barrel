import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  fakeFetch,
  me,
  printer,
  schedulerDecision,
  schedulerStart,
  TEST_NOW,
} from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { NextRowPanel } from './NextRowPanel.tsx';

const mittens = printer({ name: 'Mittens', mode: 'auto' });

const queue = (id: string, preset: string, kind: 'printer' | 'location') => ({
  id,
  owner: { kind, id: kind === 'printer' ? mittens.id : mittens.location.id },
  preset,
  name: null,
  position: preset === 'manual' ? 0 : 1,
  ends: 'any',
  spoolLasts: false,
  rows: [],
  end: null,
});

describe('Next from the queues (rethink spec 10.2, owner 24 November)', () => {
  it('says why in one sentence, with the queues passed over as lines under it', async () => {
    const decision = schedulerDecision({
      printerId: mittens.id,
      outcome: 'suggested',
      passedOver: [{ queue: { id: 'own-manual', name: null, preset: 'manual' }, why: 'empty' }],
      start: schedulerStart({ queue: { id: 'queue-day', name: null, preset: 'day' } }),
    });
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === `/api/printers/${mittens.id}/next-row`) {
        return { status: 200, body: { decision, presenceEnd: null } };
      }
      if (path === `/api/printers/${mittens.id}/queues`) {
        return {
          status: 200,
          body: {
            ownOnly: false,
            own: [queue('own-manual', 'manual', 'printer')],
            location: [queue('queue-day', 'day', 'location')],
          },
        };
      }
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<NextRowPanel printer={mittens} onStart={() => {}} />, {
      fetch,
      clock: new FakeClock(TEST_NOW),
    });
    const location = mittens.location.name;
    expect(
      await screen.findByText(
        `Mittens takes it from Day, ${location}: it ends at 03:25, the only plate that fits.`,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent('Manual, Mittens: nothing to print');
  });
});
