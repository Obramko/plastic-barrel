import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { fakeFetch, printRun, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { useClearingHost } from './clearing.tsx';

// The rejects dialog arrives only when the test lets it: a slow connection, held still.
const connection = vi.hoisted(() => {
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { arrived, arrive: () => arrive() };
});
vi.mock('./RejectsDialog.tsx', async (original) => {
  await connection.arrived;
  return original();
});

const clock = new FakeClock(TEST_NOW);
const MITTENS = '00000000-0000-4000-8000-000000000001';

function AskRejects() {
  const host = useClearingHost();
  return (
    <button
      type="button"
      onClick={() =>
        host.askRejects({ id: MITTENS, name: 'Mittens' }, printRun({ printerId: MITTENS }))
      }
    >
      Count the rejects
    </button>
  );
}

it('shows the dialog loading while its code is on the way, then the dialog itself', async () => {
  renderInApp(<AskRejects />, {
    clock,
    fetch: fakeFetch((_method, path) =>
      path === '/api/parts' ? { status: 200, body: [] } : { status: 404, body: {} },
    ),
  });
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Count the rejects' }));

  const loading = await screen.findByRole('dialog', { name: 'Mittens' });
  expect(within(loading).getByRole('status')).toHaveTextContent('Loading…');
  // The page under it stays.
  expect(
    screen.getByRole('button', { name: 'Count the rejects', hidden: true }),
  ).toBeInTheDocument();

  connection.arrive();
  expect(await screen.findByRole('dialog', { name: 'Rejects on Mittens' })).toBeVisible();
  expect(screen.queryByRole('status')).toBeNull();
});
