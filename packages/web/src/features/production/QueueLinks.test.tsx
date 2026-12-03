import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { QueueLinks } from './OrderDetail.tsx';

const CAT_ROOM = '00000000-0000-4000-8000-0000000000c1';
const place = (rowId: string, preset: 'night' | 'manual', cap: number | null) => ({
  queueId: `${preset}-queue`,
  rowId,
  owner: { kind: 'location' as const, id: CAT_ROOM },
  preset,
  name: null,
  cap,
});

describe('the queues an order part is in (shared order counter 8.1)', () => {
  it('names each queue and the cap where a row has one', async () => {
    renderInApp(<QueueLinks places={[place('a', 'night', null), place('b', 'manual', 10)]} />, {
      clock: new FakeClock(TEST_NOW),
    });
    expect(await screen.findByRole('link', { name: 'Night' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manual (not more than 10)' })).toBeInTheDocument();
  });
});
