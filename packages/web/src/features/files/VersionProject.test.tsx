import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PlateDetail } from '../production/PlateDetail.tsx';

const PLATE = '00000000-0000-4000-8000-00000000dddd';
const V1 = '00000000-0000-4000-8000-0000000000e1';
const V2 = '00000000-0000-4000-8000-0000000000e2';

const version = (id: string, number: number) => ({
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
});

const file = (id: string, role: string) => ({
  sizeBytes: 2_400_000,
  url: `/api/plate-versions/${id}/files/${role}`,
});

const PROJECT = {
  sizeBytes: 3_100_000,
  url: `/api/plate-versions/${V2}/project`,
  plate: 1,
  checked: true,
  slicer: { name: 'BambuStudio', version: '2.4.1' },
  differences: [],
  attachedBy: 'whiskers',
  attachedAt: TEST_NOW.toISOString(),
};

const CHECK = {
  state: 'matched',
  plate: 1,
  plates: [
    { index: 1, objects: [{ name: 'Handle', copies: 4 }] },
    { index: 2, objects: [{ name: 'Feather clip', copies: 2 }] },
  ],
  differences: [{ key: 'sparse_infill_density', project: '15%', file: '20%' }],
  slicer: { name: 'BambuStudio', version: '2.4.1' },
  mismatch: true,
};

const SETTINGS = {
  state: 'not_written',
  slicer: null,
  profiles: null,
  changedFromBase: null,
  settings: null,
  objectSettings: [
    {
      name: 'Handle',
      copies: 4,
      settings: [{ key: 'brim_type', value: 'no_brim' }],
      parts: [{ name: 'Grip', settings: [{ key: 'wall_loops', value: '4' }] }],
      layerRanges: [
        { minZ: 0, maxZ: 2.4, settings: [{ key: 'sparse_infill_density', value: '100%' }] },
      ],
    },
  ],
};

function serve(permissions: string[]) {
  return fakeFetch((method, path, _body, query) => {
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
            versions: [version(V1, 1), version(V2, 2)],
          },
        ],
      };
    }
    const files = path.match(/^\/api\/plate-versions\/([^/]+)\/files$/);
    if (files !== null) {
      const id = files[1] ?? '';
      return {
        status: 200,
        body: {
          original: file(id, 'original'),
          marked: file(id, 'marked'),
          thumbnail: null,
          project: id === V2 ? PROJECT : null,
          printerPath: 'Wand handles x4 v1.gcode',
          origin: null,
        },
      };
    }
    if (method === 'PUT' && path === `/api/plate-versions/${V1}/project`) {
      return query.get('accept') === 'mismatch'
        ? { status: 200, body: { state: 'attached', check: CHECK } }
        : {
            status: 409,
            body: { error: 'does not fit', code: 'project_mismatch', check: CHECK },
          };
    }
    if (path === `/api/plate-versions/${V2}/settings`) return { status: 200, body: SETTINGS };
    return { status: 404, body: { error: 'none', code: 'not_found' } };
  });
}

function render(permissions: string[]) {
  const fetch = serve(permissions);
  renderInApp(<PlateDetail plateId={PLATE} />, { fetch, clock: new FakeClock(TEST_NOW) });
  return fetch;
}

describe('the slicer project of a version', () => {
  it('offers the download, replace and remove to a person who confirms files', async () => {
    render(['catalog.view', 'files.upload', 'files.confirm']);
    const download = await screen.findByRole('link', { name: /Project/ });
    expect(download).toHaveAttribute('href', `/api/plate-versions/${V2}/project`);
    expect(screen.getByRole('button', { name: 'Remove the project of version 2' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Replace' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add project' })).toBeVisible();
  });

  it('shows only the download to a person who cannot upload', async () => {
    render(['catalog.view']);
    await screen.findByRole('link', { name: /Project/ });
    expect(screen.queryByRole('button', { name: 'Add project' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
  });

  it('asks before attaching a project whose settings differ', async () => {
    const user = userEvent.setup();
    const fetch = render(['catalog.view', 'files.upload']);
    await screen.findByRole('button', { name: 'Add project' });
    const input = document.querySelector('input[type="file"][accept*=".3mf"]') as HTMLInputElement;
    await user.upload(input, new File(['PK'], 'Cat wand.3mf', { type: 'model/3mf' }));
    const dialog = await screen.findByRole('dialog', { name: 'Attach this project anyway?' });
    const body = within(dialog);
    expect(body.getByText('Plate 1 of the project matches version 1.')).toBeInTheDocument();
    expect(body.getByText('sparse_infill_density')).toBeInTheDocument();
    expect(body.getByText('15%')).toBeInTheDocument();
    await user.click(body.getByRole('button', { name: 'Attach anyway' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const puts = fetch.calls.filter((call) => call.method === 'PUT');
    expect(puts).toHaveLength(2);
  });

  it('shows the settings changed on single objects in the settings dialog', async () => {
    const user = userEvent.setup();
    render(['catalog.view']);
    await user.click(await screen.findByRole('button', { name: 'Slicer settings of version 2' }));
    const dialog = await screen.findByRole('dialog');
    const region = await within(dialog).findByRole('region', {
      name: 'Settings of single objects',
    });
    const body = within(region);
    expect(body.getByText('Handle, 4 copies')).toBeInTheDocument();
    expect(body.getByText('no_brim')).toBeInTheDocument();
    expect(body.getByText('Part: Grip')).toBeInTheDocument();
    expect(body.getByText('Layers from 0 to 2.4 mm')).toBeInTheDocument();
  });
});
