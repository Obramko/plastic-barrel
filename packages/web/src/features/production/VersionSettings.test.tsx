import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PlateDetail } from './PlateDetail.tsx';
import { settingsChanges } from './VersionSettings.tsx';

const PLATE = '00000000-0000-4000-8000-00000000dddd';
const V1 = '00000000-0000-4000-8000-0000000000e1';
const V2 = '00000000-0000-4000-8000-0000000000e2';
const V3 = '00000000-0000-4000-8000-0000000000e3';
const V4 = '00000000-0000-4000-8000-0000000000e4';
const V5 = '00000000-0000-4000-8000-0000000000e5';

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

function read(values: Record<string, string>, cut: string[] = []) {
  return {
    state: 'read',
    slicer: { name: 'OrcaSlicer', version: '2.4.1' },
    profiles: {
      print: { name: '0.20mm Standard @Cat Tower - Whiskers', base: '0.20mm Standard @Cat Tower' },
      filaments: [{ name: 'Cat PLA Black', base: 'Generic PLA @System' }],
      printer: { name: 'Cat Tower 0.4 nozzle', base: null },
    },
    changedFromBase: {
      print: ['brim_type', 'sparse_infill_density'],
      filaments: [[]],
      printer: [],
      ungrouped: [],
    },
    settings: Object.keys(values)
      .sort()
      .map((key) => ({ key, value: values[key], cut: cut.includes(key) })),
  };
}

const NONE = { slicer: null, profiles: null, changedFromBase: null, settings: null };

const SETTINGS: Record<string, unknown> = {
  [V1]: read({ sparse_infill_density: '15%', brim_type: 'auto_brim', layer_height: '0.2' }),
  [V2]: read(
    {
      sparse_infill_density: '20%',
      brim_type: 'no_brim',
      layer_height: '0.2',
      machine_start_gcode: 'START_PRINT BED_TEMP=60\\nM117 Purring\\nM117 Meow',
    },
    ['machine_start_gcode'],
  ),
  [V3]: { state: 'not_written', ...NONE },
  [V4]: { state: 'unknown', ...NONE },
  [V5]: {
    ...read({ brim_type: 'no_brim', nozzle_temperature: '225', z_hop: '0.4' }),
    changedFromBase: {
      print: [],
      filaments: [[]],
      printer: [],
      ungrouped: ['brim_type', 'nozzle_temperature', 'z_hop'],
    },
  },
};

function serve() {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions: ['plates.view'] }) };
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
            versions: [
              version(V1, 1),
              version(V2, 2),
              version(V3, 3),
              version(V4, 4),
              version(V5, 5),
            ],
          },
        ],
      };
    }
    const match = path.match(/^\/api\/plate-versions\/([^/]+)\/settings$/);
    if (match !== null) return { status: 200, body: SETTINGS[match[1] ?? ''] };
    return { status: 404, body: { error: 'none', code: 'not_found' } };
  });
}

async function open(number: number) {
  const user = userEvent.setup();
  renderInApp(<PlateDetail plateId={PLATE} />, { fetch: serve(), clock: new FakeClock(TEST_NOW) });
  await user.click(
    await screen.findByRole('button', { name: `Slicer settings of version ${number}` }),
  );
  return { user, dialog: await screen.findByRole('dialog') };
}

describe('settingsChanges', () => {
  it('lists the keys whose values differ, by key, with a missing side as null', () => {
    expect(
      settingsChanges(
        [
          { key: 'a', value: '1', cut: false },
          { key: 'b', value: '2', cut: false },
          { key: 'd', value: 'x', cut: false },
        ],
        [
          { key: 'a', value: '1', cut: false },
          { key: 'b', value: '3', cut: false },
          { key: 'c', value: 'new', cut: false },
        ],
      ),
    ).toEqual([
      { key: 'b', before: '2', after: '3' },
      { key: 'c', before: null, after: 'new' },
      { key: 'd', before: 'x', after: null },
    ]);
  });
});

describe('the slicer settings of a version', () => {
  it('shows the profiles, what changed since the previous version and from the base', async () => {
    const { dialog } = await open(2);
    const body = within(dialog);
    expect(await body.findByText('0.20mm Standard @Cat Tower - Whiskers')).toBeInTheDocument();
    expect(body.getByText('OrcaSlicer 2.4.1')).toBeInTheDocument();
    expect(body.getByText('Based on 0.20mm Standard @Cat Tower')).toBeInTheDocument();

    const since = body.getByRole('region', { name: 'Changed since version 1' });
    const changed = within(since).getAllByRole('row');
    // A header row, then brim_type, machine_start_gcode and sparse_infill_density.
    expect(changed).toHaveLength(4);
    expect(
      within(changed[3] as HTMLElement).getByText('sparse_infill_density'),
    ).toBeInTheDocument();
    expect(within(changed[3] as HTMLElement).getByText('15%')).toBeInTheDocument();
    expect(within(changed[3] as HTMLElement).getByText('20%')).toBeInTheDocument();

    const base = body.getByRole('region', { name: 'Changed from the base profiles' });
    expect(within(base).getByText('brim_type')).toBeInTheDocument();
    expect(within(base).getByText('no_brim')).toBeInTheDocument();

    expect(body.getByText(/not in the file/)).toBeInTheDocument();
  });

  it('compares with another version picked in the select', async () => {
    const { user, dialog } = await open(2);
    const body = within(dialog);
    await body.findByRole('region', { name: 'Changed since version 1' });
    await user.click(body.getByRole('button', { name: /Compare with/ }));
    await user.click(await screen.findByRole('option', { name: 'Version 3' }));
    expect(await body.findByText('Version 3 has no settings to compare with.')).toBeInTheDocument();
  });

  it('keeps every key folded, searchable, with long values folded to their first line', async () => {
    const { user, dialog } = await open(2);
    const body = within(dialog);
    const all = await body.findByRole('button', { name: 'All settings (4)' });
    expect(body.queryByRole('searchbox')).toBeNull();
    await user.click(all);
    await user.type(body.getByRole('searchbox', { name: 'Find a key or a value' }), 'start');
    const list = body.getByRole('region', { name: 'All settings (4)' });
    expect(within(list).queryByText('layer_height')).toBeNull();
    expect(within(list).getByText('START_PRINT BED_TEMP=60')).toBeInTheDocument();
    expect(within(list).queryByText(/Purring/)).toBeNull();
    expect(within(list).getByText(/cut at 64 KiB/)).toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: 'Show all 3 lines' }));
    expect(within(list).getByText(/Purring/)).toBeInTheDocument();
  });

  it('version 1 has nothing earlier to compare with', async () => {
    const { dialog } = await open(1);
    expect(
      await within(dialog).findByText('Version 1 has no earlier version to compare with.'),
    ).toBeInTheDocument();
  });

  it('says when the slicer wrote no settings and when they are not known', async () => {
    const { dialog } = await open(3);
    expect(
      await within(dialog).findByText('The slicer did not write its settings into this file.'),
    ).toBeInTheDocument();
  });

  it('lists the changed keys in one list when the file does not group them by profile', async () => {
    const { dialog } = await open(5);
    const body = within(dialog);
    expect(await body.findAllByText('Filament, slot 0')).toHaveLength(1);
    const base = body.getByRole('region', { name: 'Changed from the base profiles' });
    expect(
      within(base).getByText(
        'The slicer did not write which profile each of these keys belongs to.',
      ),
    ).toBeInTheDocument();
    expect(within(base).queryByText('Filament, slot 0')).toBeNull();
    expect(within(base).getByText('nozzle_temperature')).toBeInTheDocument();
    expect(within(base).getByText('225')).toBeInTheDocument();
    expect(within(base).getByText('z_hop')).toBeInTheDocument();
  });

  it('says when the settings are not known', async () => {
    const { dialog } = await open(4);
    expect(
      await within(dialog).findByText(/The slicer settings of this version are not known/),
    ).toBeInTheDocument();
  });
});
