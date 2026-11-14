import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PlateDetail } from './PlateDetail.tsx';

const PLATE = '00000000-0000-4000-8000-00000000dddd';
const OLD = '00000000-0000-4000-8000-0000000000e1';
const NEW = '00000000-0000-4000-8000-0000000000e2';

const version = (id: string, number: number, change: Record<string, unknown> = {}) => ({
  id,
  number,
  createdAt: TEST_NOW.toISOString(),
  durationS: 3600,
  bedTempC: 60,
  yields: {},
  slots: [],
  roles: [],
  hasFile: true,
  unmapped: [],
  pauseChanges: [],
  filesDeletedAt: null,
  ...change,
});

function serve(
  permissions: string[],
  versions = [version(OLD, 1), version(NEW, 2)],
  deleted: string[] = [],
) {
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/plates') {
      return {
        status: 200,
        body: [
          {
            id: PLATE,
            name: 'Wand handles x4',
            printerProfileId: '00000000-0000-4000-8000-00000000ffff',
            requiredTags: [],
            archived: false,
            versions,
          },
        ],
      };
    }
    if (method === 'DELETE') {
      deleted.push(path);
      return { status: 204 };
    }
    if (path === '/api/print-runs') {
      return {
        status: 200,
        body: [
          {
            id: '00000000-0000-4000-8000-000000000001',
            printerId: null,
            printerName: 'Luna',
            versionId: NEW,
            plate: { id: PLATE, name: 'Wand handles x4', versionNumber: 2 },
            source: 'manager',
            startedBy: null,
            startedByName: null,
            path: 'Wand handles x4.gcode',
            jobId: null,
            state: 'ended',
            outcome: 'complete',
            reason: null,
            yields: {},
            rejects: {},
            excludedParts: {},
            details: null,
            allocation: [],
            slots: [],
            spoolChanges: [],
            overrides: { block: null, overBudget: false },
            reachedAt: {},
            settledAt: null,
            createdAt: TEST_NOW.toISOString(),
            upload: null,
            changesPassed: 0,
            pauseChange: null,
          },
        ],
      };
    }
    return { status: 404, body: { error: 'none', code: 'not_found' } };
  });
}

const clock = () => new FakeClock(TEST_NOW);
const CONFIRM = ['plates.view', 'files.confirm'];

describe('a plate’s files and prints', () => {
  it('a version lists where it printed', async () => {
    renderInApp(<PlateDetail plateId={PLATE} />, { fetch: serve(CONFIRM), clock: clock() });
    expect(await screen.findByRole('heading', { name: 'Prints' })).toBeInTheDocument();
    expect(await screen.findByText('Luna')).toBeInTheDocument();
    expect(screen.getByText('Wand handles x4, version 2')).toBeInTheDocument();
  });

  it('an old version’s file is deleted after a word; the newest has no such button', async () => {
    const deleted: string[] = [];
    const user = userEvent.setup();
    renderInApp(<PlateDetail plateId={PLATE} />, {
      fetch: serve(CONFIRM, undefined, deleted),
      clock: clock(),
    });
    const button = await screen.findByRole('button', { name: 'Delete the file of version 1' });
    expect(screen.queryByRole('button', { name: 'Delete the file of version 2' })).toBeNull();
    await user.click(button);
    expect(deleted).toEqual([]);
    await user.click(await screen.findByRole('button', { name: 'Delete file' }));
    await waitFor(() => expect(deleted).toEqual([`/api/plate-versions/${OLD}/files`]));
  });

  it('a version whose file was deleted says so', async () => {
    const gone = version(OLD, 1, { hasFile: false, filesDeletedAt: TEST_NOW.toISOString() });
    renderInApp(<PlateDetail plateId={PLATE} />, {
      fetch: serve(CONFIRM, [gone, version(NEW, 2)]),
      clock: clock(),
    });
    expect(await screen.findByText('File deleted')).toBeInTheDocument();
  });

  it('someone without files.confirm is not offered it', async () => {
    renderInApp(<PlateDetail plateId={PLATE} />, {
      fetch: serve(['plates.view']),
      clock: clock(),
    });
    await screen.findByText('Version 1');
    expect(screen.queryByRole('button', { name: /Delete the file/ })).toBeNull();
  });

  it('a confirmer who opens the page has looked at its versions; someone else has not', async () => {
    const seen = `/api/plates/${PLATE}/versions-seen`;
    const confirmer = serve(CONFIRM);
    renderInApp(<PlateDetail plateId={PLATE} />, { fetch: confirmer, clock: clock() });
    await waitFor(() =>
      expect(confirmer.calls).toContainEqual(
        expect.objectContaining({ method: 'POST', path: seen }),
      ),
    );
    expect(confirmer.calls.filter((call) => call.path === seen)).toHaveLength(1);

    const viewer = serve(['plates.view']);
    renderInApp(<PlateDetail plateId={PLATE} />, { fetch: viewer, clock: clock() });
    await screen.findAllByText('Version 1');
    expect(viewer.calls.some((call) => call.path === seen)).toBe(false);
  });
});
