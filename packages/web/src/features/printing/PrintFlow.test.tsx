import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrintFlow } from './PrintFlow.tsx';

const LUNA = '00000000-0000-4000-8000-00000000aaaa';
const PLATE = '00000000-0000-4000-8000-00000000bbb1';
const VERSION = '00000000-0000-4000-8000-00000000ccc1';

// The picker stands in for its file browser, whose link dialog has tests of its own.
vi.mock('./PlatePicker.tsx', async (original) => ({
  ...(await original<typeof import('./PlatePicker.tsx')>()),
  PlatePicker: (props: { onLinked: (id: string) => void; onPickPlate: (id: string) => void }) => (
    <>
      <button type="button" onClick={() => props.onLinked(VERSION)}>
        Linked
      </button>
      <button type="button" onClick={() => props.onPickPlate(PLATE)}>
        Named
      </button>
    </>
  ),
}));

const choice = {
  plateId: PLATE,
  plateName: 'Bell',
  versionId: VERSION,
  versionNumber: 1,
  thumbnailUrl: null,
  durationS: 5400,
  grams: 64,
  onPrinter: false,
};
const preview = {
  allocation: [],
  spool: null,
  warnings: [],
  runout: [],
  block: null,
  power: null,
  hurdles: [],
  refusals: [],
  bedOverrun: null,
  batches: [],
  names: { parts: {}, profiles: {} },
};

function open(answers: Array<Record<string, unknown>>) {
  const release = Promise.withResolvers<void>();
  let reads = 0;
  const server = fakeFetch((_method, path) => {
    if (path === '/api/auth/me')
      return { status: 200, body: me({ permissions: ['prints.start'] }) };
    if (path === '/api/printers') {
      return { status: 200, body: [printer({ id: LUNA, name: 'Luna' })] };
    }
    if (path === `/api/printers/${LUNA}/plates`) {
      const answer = answers[Math.min(reads, answers.length) - 1];
      return {
        status: 200,
        body: { printable: [], refused: [], hurdles: [], refusals: [], ...answer },
      };
    }
    if (path === `/api/printers/${LUNA}/start-preview`) return { status: 200, body: preview };
    return { status: 404 };
  });
  const fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith('/plates')) {
        reads += 1;
        if (reads > 1) await release.promise;
      }
      return server(input, init);
    },
    { calls: server.calls },
  );
  renderInApp(<PrintFlow printerId={LUNA} onClose={() => {}} />, {
    fetch,
    clock: new FakeClock(TEST_NOW),
  });
  return { release, reads: () => reads };
}

describe('PrintFlow', () => {
  it('after a link it says nothing until the plates are read again', async () => {
    const user = userEvent.setup();
    const { release, reads } = open([{}, { printable: [choice] }]);
    await user.click(await screen.findByRole('button', { name: 'Linked' }));
    await waitFor(() => expect(reads()).toBe(2));
    expect(screen.queryByText('This plate cannot print on Luna now.')).toBeNull();
    release.resolve();
    expect(await screen.findByRole('heading', { name: 'Print Bell on Luna' })).toBeInTheDocument();
  });

  it('a plate asked for by name says why it is refused', async () => {
    const user = userEvent.setup();
    const refused = [
      { plateId: PLATE, versionId: VERSION, refusals: ['other_profile'], bedOverrun: null },
    ];
    open([{ refused }]);
    await user.click(await screen.findByRole('button', { name: 'Named' }));
    expect(
      await screen.findByText("This file was sliced for another printer profile than Luna's."),
    ).toBeInTheDocument();
  });
});
