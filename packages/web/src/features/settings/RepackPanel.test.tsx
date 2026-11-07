import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { RepackPanel } from './RepackPanel.tsx';
import type { RepackStatus } from './repackQuery.ts';

const IDLE: RepackStatus = {
  state: 'idle',
  pending: { files: 0, bytes: 0, neededBytes: 0 },
  run: null,
};
const TODO: RepackStatus = {
  ...IDLE,
  pending: { files: 34, bytes: 1_004_000_000, neededBytes: 0 },
};
const RUN = {
  doneFiles: 17,
  totalFiles: 34,
  doneBytes: 480_000_000,
  totalBytes: 958_000_000,
  failedFiles: 0,
  etaSeconds: 12,
  stopped: null,
};

function open(first: RepackStatus, answers: { post?: RepackStatus } = {}) {
  let status = first;
  const fetch = fakeFetch((method, path) => {
    if (path !== '/api/files/repack') return { status: 200, body: {} };
    if (method === 'POST' && answers.post !== undefined) {
      status = answers.post;
      return { status: 202, body: status };
    }
    if (method === 'DELETE') {
      status = { ...status, state: 'cancelling' };
      return { status: 204 };
    }
    return { status: 200, body: status };
  });
  renderInApp(<RepackPanel />, { fetch, clock: new FakeClock(TEST_NOW) });
  return { fetch };
}

describe('RepackPanel', () => {
  it('the button is disabled with nothing to repack', async () => {
    open(IDLE);
    expect(await screen.findByText('All stored files match these settings.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Repack' })).toBeDisabled();
  });

  it('says how much is out of line', async () => {
    open(TODO);
    expect(
      await screen.findByText('34 files, 1,004 MB, differ from these settings.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Repack' })).toBeEnabled();
  });

  it('says what unpacking takes', async () => {
    open({ ...TODO, pending: { ...TODO.pending, neededBytes: 770_000_000 } });
    expect(await screen.findByText('Unpacking takes 770 MB more disk.')).toBeVisible();
  });

  it('the button starts a run and shows its progress', async () => {
    const user = userEvent.setup();
    const { fetch } = open(TODO, { post: { ...TODO, state: 'running', run: RUN } });
    await user.click(await screen.findByRole('button', { name: 'Repack' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/files/repack',
        body: undefined,
      }),
    );
    expect(await screen.findByText('17 of 34 files, 480 of 958 MB')).toBeVisible();
    expect(screen.getByText('About 12 s left')).toBeVisible();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  });

  it('cancel asks the server and shows that it stops after this file', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ ...TODO, state: 'running', run: RUN });
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(fetch.calls.some((call) => call.method === 'DELETE')).toBe(true));
    expect(await screen.findByText('Stopping after this file')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('reports a finished run', async () => {
    open({ ...IDLE, run: { ...RUN, doneFiles: 34, stopped: 'finished' } });
    expect(await screen.findByText('Repacked 34 files.')).toBeVisible();
    expect(screen.getByText('All stored files match these settings.')).toBeVisible();
  });

  it('drops a clean result once new files are out of line', async () => {
    open({ ...TODO, run: { ...RUN, doneFiles: 34, stopped: 'finished' } });
    expect(
      await screen.findByText('34 files, 1,004 MB, differ from these settings.'),
    ).toBeVisible();
    expect(screen.queryByText('Repacked 34 files.')).toBeNull();
  });

  it('names failed files', async () => {
    open({ ...TODO, run: { ...RUN, doneFiles: 31, failedFiles: 2, stopped: 'finished' } });
    expect(
      await screen.findByText(
        'Repacked 31 files. 2 files could not be repacked and stay as they were.',
      ),
    ).toBeVisible();
  });

  it('names a full disk', async () => {
    open({ ...TODO, run: { ...RUN, doneFiles: 12, stopped: 'storage_full' } });
    expect(
      await screen.findByText(
        'Stopped: the disk reached the free space to keep. Repacked 12 files.',
      ),
    ).toBeVisible();
  });

  it('names a cancelled run', async () => {
    open({ ...TODO, run: { ...RUN, doneFiles: 3, stopped: 'cancelled' } });
    expect(await screen.findByText('Cancelled. Repacked 3 files.')).toBeVisible();
  });

  it('shows why a start was refused', async () => {
    const user = userEvent.setup();
    const fetch = fakeFetch((method) =>
      method === 'POST'
        ? { status: 409, body: { code: 'repack_running', message: 'Repacking is already running' } }
        : { status: 200, body: TODO },
    );
    renderInApp(<RepackPanel />, { fetch, clock: new FakeClock(TEST_NOW) });
    await user.click(await screen.findByRole('button', { name: 'Repack' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Repacking is already running.');
  });
});
