import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, schedulerDecision, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { useNextLine, useNothingWhy } from './decisionText.tsx';
import type { Decision } from './queries.ts';

/** Whiskers waits for Murka and Barsik to be cleared, for seven minutes at most. */
const together: Decision = schedulerDecision({
  kind: 'nothing',
  start: null,
  nothing: {
    why: 'together',
    together: {
      until: new Date(TEST_NOW.getTime() + 7 * 60_000).toISOString(),
      withPrinters: [
        { id: 'murka', name: 'Murka' },
        { id: 'barsik', name: 'Barsik' },
      ],
      bedTempC: 60,
    },
    spool: null,
  },
});

function Lines({ decision }: { decision: Decision }) {
  const next = useNextLine();
  const why = useNothingWhy();
  return (
    <>
      <p data-testid="tile">{next(decision)}</p>
      <p data-testid="why">{why(decision)}</p>
    </>
  );
}

describe('the words for a printer that waits for its visit (rethink spec 7.3a)', () => {
  it('says whom it chooses its plate with, and by when', async () => {
    renderInApp(<Lines decision={together} />, {
      clock: new FakeClock(TEST_NOW),
      fetch: fakeFetch(() => ({ status: 200, body: me() })),
    });
    const line = /^Chooses its plate together with Murka and Barsik, by \d\d:\d\d$/;
    expect(await screen.findByTestId('tile')).toHaveTextContent(line);
    expect(screen.getByTestId('why')).toHaveTextContent(line);
  });
});
