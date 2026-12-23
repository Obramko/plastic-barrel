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
  currentVersionId: string | null = versions.at(-1)?.id ?? null,
  answer: { status: number; body?: unknown } = { status: 204 },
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
            currentVersionId,
          },
        ],
      };
    }
    if (method === 'DELETE' || method === 'PUT') return answer;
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
            loop: null,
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

  it('the current version has the chip and no "Make current"; an older one is made current after a word', async () => {
    const user = userEvent.setup();
    const fetch = serve(CONFIRM);
    renderInApp(<PlateDetail plateId={PLATE} />, { fetch, clock: clock() });
    expect(await screen.findAllByText('current')).not.toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: 'Actions for version 2' }));
    expect(screen.queryByRole('menuitem', { name: 'Make current' })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Actions for version 1' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Make current' }));
    expect(
      await screen.findByRole('heading', { name: 'Make version 1 current?' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Make current' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/plates/${PLATE}/current-version`,
        body: { versionId: OLD },
      }),
    );
  });

  it('a version is deleted after a word that names the version that becomes current', async () => {
    const user = userEvent.setup();
    const fetch = serve(CONFIRM);
    renderInApp(<PlateDetail plateId={PLATE} />, { fetch, clock: clock() });
    await user.click(await screen.findByRole('button', { name: 'Actions for version 2' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete version' }));
    expect(await screen.findByText(/Version 1 becomes current\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete version' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual(
        expect.objectContaining({ method: 'DELETE', path: `/api/plate-versions/${NEW}` }),
      ),
    );
  });

  it('a refusal shows in the dialog', async () => {
    const user = userEvent.setup();
    const refusal = { status: 409, body: { error: 'parts', code: 'parts_differ' } };
    renderInApp(<PlateDetail plateId={PLATE} />, {
      fetch: serve(CONFIRM, undefined, undefined, refusal),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Actions for version 1' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Make current' }));
    await user.click(await screen.findByRole('button', { name: 'Make current' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/queue rows print this plate/i);
  });

  it('a plate whose only version is current has nothing to offer on it', async () => {
    renderInApp(<PlateDetail plateId={PLATE} />, {
      fetch: serve(CONFIRM, [version(OLD, 1)]),
      clock: clock(),
    });
    await screen.findAllByText('Version 1');
    expect(screen.queryByRole('button', { name: 'Actions for version 1' })).toBeNull();
  });

  it('a version that cannot print offers only "Delete version"', async () => {
    const user = userEvent.setup();
    const unsliced = version(NEW, 2, { durationS: null });
    renderInApp(<PlateDetail plateId={PLATE} />, {
      fetch: serve(CONFIRM, [version(OLD, 1), unsliced], OLD),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Actions for version 2' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete version' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Make current' })).toBeNull();
  });

  it('a version whose file was deleted says so', async () => {
    const gone = version(OLD, 1, { hasFile: false, filesDeletedAt: TEST_NOW.toISOString() });
    renderInApp(<PlateDetail plateId={PLATE} />, {
      fetch: serve(CONFIRM, [gone, version(NEW, 2)]),
      clock: clock(),
    });
    expect(await screen.findByText(/^File deleted on .*\d{4}/)).toBeInTheDocument();
    expect(screen.getByText('It cannot print. Its counts and prints stay.')).toBeInTheDocument();
  });

  it('someone without files.confirm is not offered it', async () => {
    renderInApp(<PlateDetail plateId={PLATE} />, {
      fetch: serve(['plates.view']),
      clock: clock(),
    });
    await screen.findByText('Version 1');
    expect(screen.queryByRole('button', { name: /Actions for version/ })).toBeNull();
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
