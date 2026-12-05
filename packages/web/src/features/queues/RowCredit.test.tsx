import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { QueueRow } from './queries.ts';
import { useRowCandidate } from './RowCredit.tsx';

const mittens = printer({ name: 'Mittens', mode: 'manual' });
const HANDLES = 'plate-wand-handles';
const HANDLE = 'part-wand-handle';

function row(id: string, position: number): QueueRow {
  return {
    id,
    queueId: 'day',
    orderId: null,
    group: 1,
    position,
    plateIds: [HANDLES],
    targets: { [HANDLE]: 8 },
    rules: {},
    progress: { [HANDLE]: { target: 8, made: 0, printing: 0, left: 8 } },
    done: false,
  };
}

function Probe({ rowId }: { rowId?: string }) {
  const candidate = useRowCandidate(mittens.id, HANDLES, rowId);
  return <p>{candidate === null ? 'no row' : `row ${candidate.row.id}`}</p>;
}

function render(refused: string[], rowId?: string) {
  const fetch = fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === `/api/printers/${mittens.id}/queues`) {
      return {
        status: 200,
        body: {
          locationId: mittens.location.id,
          ownOnly: false,
          own: [],
          location: [
            {
              id: 'day',
              owner: { kind: 'location', id: mittens.location.id },
              preset: 'day',
              name: null,
              position: 1,
              ends: 'any',
              spoolLasts: false,
              rows: [row('pink-handles', 0), row('any-handles', 1)],
              end: null,
            },
          ],
        },
      };
    }
    if (path === `/api/printers/${mittens.id}/row-colour-refusals`) {
      return { status: 200, body: { rowIds: refused } };
    }
    return { status: 200, body: [] };
  });
  renderInApp(<Probe {...(rowId === undefined ? {} : { rowId })} />, {
    fetch,
    clock: new FakeClock(TEST_NOW),
  });
}

describe('the row a start by hand counts for (spec 8.4, colour rules 6.5)', () => {
  it('passes over a row whose colour rule the loaded spool does not meet, as the player does', async () => {
    // Mittens holds black PLA; the first row wants pink handles only.
    render(['pink-handles']);
    expect(await screen.findByText('row any-handles')).toBeInTheDocument();
  });

  it('takes the first row when the spool meets every rule', async () => {
    render([]);
    expect(await screen.findByText('row pink-handles')).toBeInTheDocument();
  });

  it('keeps the row a person asked for by name', async () => {
    render(['pink-handles'], 'pink-handles');
    expect(await screen.findByText('row pink-handles')).toBeInTheDocument();
  });
});
