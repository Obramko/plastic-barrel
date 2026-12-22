import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, PRODUCTION_VIEWS, printerProfile, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { LinkFileDialog } from './LinkFileDialog.tsx';

/** The AI's hints in "Link the file" (part suggestions spec, "In the dialog"). */

const CAT_TOWER = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e1',
  name: 'Cat Tower 0.4',
});
const HANDLE = '00000000-0000-4000-8000-00000000a001';
const BLACK = '00000000-0000-4000-8000-00000000d001';
const UPLOAD = '00000000-0000-4000-8000-00000000f001';
const mittens = me({
  username: 'mittens',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'files.upload', 'files.confirm'],
});

/** Object → the new part's name the farm proposes, or null for one it knows. */
type Objects = Record<string, string | null>;
type Hint = {
  objects: string[];
  kind: 'part' | 'new_part' | 'not_a_part' | 'none';
  partId?: string;
  newPartName?: string;
};

function detail(objects: Objects, partSuggestionsBy: string | null) {
  return {
    id: UPLOAD,
    originalName: 'toys.gcode',
    source: 'browser',
    sentBy: mittens.id,
    sentByName: 'mittens',
    slicerEndpointId: null,
    sourcePrinterId: null,
    sourcePath: null,
    printRequested: false,
    hasProject: false,
    slicerPlate: null,
    slicerLink: null,
    partSuggestionsBy,
    state: 'waiting',
    reasons: ['new_plate'],
    analysis: {
      slicer: { family: 'prusa', name: 'OrcaSlicer', version: '2.2.0' },
      printTimeS: 2700,
      printer: { settingsId: null, model: 'Cat Tower', variant: '0.4', nozzleDiametersMm: [0.4] },
      slots: [
        {
          slot: 0,
          profileName: 'Cat PLA Black',
          material: 'PLA',
          grams: 12.4,
          firstLayerBedC: 60,
          feed: 'tool',
        },
      ],
      pauseChanges: [],
      objects: Object.keys(objects).map((name) => ({ name, outline: null })),
      idexMode: null,
      thumbnail: null,
    },
    proposal: {
      profileId: CAT_TOWER.id,
      plateId: null,
      newPlateName: 'Toys',
      objectMap: Object.entries(objects).map(([object, newPartName]) => ({
        object,
        partId: newPartName === null ? HANDLE : null,
        newPartName,
      })),
      mismatch: null,
    },
    versionId: null,
    createdAt: '2026-10-26T02:50:00.000Z',
    decidedAt: null,
    thumbnailUrl: null,
    candidates: {
      profiles: [{ id: CAT_TOWER.id, name: 'Cat Tower 0.4', modelName: 'Cat Tower' }],
      plates: [],
      parts: [{ id: HANDLE, name: 'Wand handle' }],
      filamentProfiles: [
        { id: BLACK, name: 'Cat PLA Black', printerProfileId: CAT_TOWER.id, material: 'PLA' },
      ],
    },
  };
}

const answered = (hints: Hint[]) => ({
  status: 200,
  body: {
    ai: { state: 'answered', connection: 'Tabby', reason: null },
    suggestions: hints.map((hint) => ({ partId: null, newPartName: null, ...hint })),
  },
});

async function open(
  objects: Objects,
  answer: () => { status: number; body?: unknown } = () => answered([]),
  by: string | null = 'Tabby',
) {
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: mittens };
    if (path === `/api/uploads/${UPLOAD}`) return { status: 200, body: detail(objects, by) };
    if (path === `/api/uploads/${UPLOAD}/part-suggestions` && method === 'POST') return answer();
    if (path === `/api/uploads/${UPLOAD}/confirm`) return { status: 409, body: { error: 'no' } };
    if (['/api/parts', '/api/plates', '/api/products'].includes(path))
      return { status: 200, body: [] };
    return { status: 404 };
  });
  renderInApp(<LinkFileDialog uploadId={UPLOAD} onDone={() => {}} />, {
    fetch,
    clock: new FakeClock(TEST_NOW),
  });
  const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
  await within(dialog).findByText('Which part is each object');
  const user = userEvent.setup();
  const asks = () => fetch.calls.filter((call) => call.path.endsWith('/part-suggestions')).length;
  const row = (label: string) => {
    const found = within(dialog).getByText(label).closest<HTMLElement>('[data-object-row]');
    if (found === null) throw new Error(`no row for ${label}`);
    return within(found);
  };
  return { dialog, user, fetch, asks, row };
}

describe('asking the AI about unknown objects', () => {
  it('is offered only with a connection and an object the farm does not know', async () => {
    const first = await open({ bell: 'Bell' }, undefined, null);
    expect(within(first.dialog).queryByRole('button', { name: 'Ask AI' })).toBeNull();
  });

  it('is not offered when the farm knows every object', async () => {
    const { dialog } = await open({ handle: null });
    expect(within(dialog).queryByRole('button', { name: 'Ask AI' })).toBeNull();
  });

  it('happens on a press, and its hints change nothing until they are used', async () => {
    const { dialog, user, asks, row } = await open(
      { wand_grip_v3: 'Wand grip v3', MOUSE_VERH: 'MOUSE VERH', temp_tower: 'Temp tower', x: 'X' },
      () =>
        answered([
          { objects: ['wand_grip_v3'], kind: 'part', partId: HANDLE },
          { objects: ['MOUSE_VERH'], kind: 'new_part', newPartName: 'Mouse lid' },
          { objects: ['temp_tower'], kind: 'not_a_part' },
          { objects: ['x'], kind: 'none' },
        ]),
    );
    expect(asks()).toBe(0);
    await user.click(within(dialog).getByRole('button', { name: 'Ask AI' }));
    expect(await row('wand_grip_v3').findByText('AI suggests: Wand handle')).toBeVisible();
    expect(row('MOUSE_VERH').getByText('AI suggests: new part “Mouse lid”')).toBeVisible();
    expect(row('temp_tower').getByText('AI suggests: not a part')).toBeVisible();
    expect(row('x').getByText('AI has no suggestion')).toBeVisible();
    expect(row('x').queryByRole('button', { name: /Use/ })).toBeNull();
    expect(row('MOUSE_VERH').getByLabelText(/Name of the new part/)).toHaveValue('MOUSE VERH');

    await user.click(row('MOUSE_VERH').getByRole('button', { name: /^Use/ }));
    expect(row('MOUSE_VERH').getByLabelText(/Name of the new part/)).toHaveValue('Mouse lid');
    expect(row('MOUSE_VERH').queryByRole('button', { name: /^Use/ })).toBeNull();
    await user.click(row('wand_grip_v3').getByRole('button', { name: /^Use/ }));
    expect(row('wand_grip_v3').queryByLabelText(/Name of the new part/)).toBeNull();
    expect(row('wand_grip_v3').getByRole('button', { name: /Wand handle/ })).toBeVisible();
    await user.click(row('temp_tower').getByRole('button', { name: /^Use/ }));
    expect(row('temp_tower').getByRole('button', { name: /Not a part/ })).toBeVisible();
    expect(asks()).toBe(1);
  });

  it('makes one new part of two objects that take the same new name', async () => {
    const { dialog, user, fetch, row } = await open({ lid_a: 'Lid a', lid_b: 'Lid b' }, () =>
      answered([
        { objects: ['lid_a'], kind: 'new_part', newPartName: 'Mouse lid' },
        { objects: ['lid_b'], kind: 'new_part', newPartName: 'Mouse lid' },
      ]),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Ask AI' }));
    await row('lid_a').findByText(/AI suggests/);
    await user.click(row('lid_a').getByRole('button', { name: /^Use/ }));
    await user.click(row('lid_b').getByRole('button', { name: /^Use/ }));
    expect(row('lid_b').queryByLabelText(/Name of the new part/)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: /Create|Link/ }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.path.endsWith('/confirm'))?.body).toMatchObject({
        objects: [
          { object: 'lid_a', newPart: { name: 'Mouse lid' } },
          { object: 'lid_b', newPart: { name: 'Mouse lid' } },
        ],
      }),
    );
  });

  it('says why there is no answer and asks again', async () => {
    let tries = 0;
    const { dialog, user, row } = await open({ bell: 'Bell' }, () => {
      tries += 1;
      return tries === 1
        ? {
            status: 200,
            body: {
              ai: { state: 'failed', connection: 'Tabby', reason: 'rate_limited' },
              suggestions: [],
            },
          }
        : answered([{ objects: ['bell'], kind: 'new_part', newPartName: 'Collar bell' }]);
    });
    await user.click(within(dialog).getByRole('button', { name: 'Ask AI' }));
    expect(
      await within(dialog).findByText('AI did not answer (Tabby: too many requests).'),
    ).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Ask AI' }));
    expect(await row('bell').findByText('AI suggests: new part “Collar bell”')).toBeVisible();
    expect(within(dialog).queryByText(/did not answer/)).toBeNull();
  });
});
