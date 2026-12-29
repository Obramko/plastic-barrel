import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { messages as ukrainian } from '../../i18n/locales/uk/messages.po';
import { fakeFetch, me, PRODUCTION_VIEWS, printerProfile, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const CAT_TOWER = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e1',
  name: 'Cat Tower 0.4',
});
const KITTEN = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e2',
  name: 'Kitten Mini 0.6',
});
const HANDLE = '00000000-0000-4000-8000-00000000a001';
const WANDS = '00000000-0000-4000-8000-00000000c002';
const BLACK = '00000000-0000-4000-8000-00000000d001';
const UPLOAD = '00000000-0000-4000-8000-00000000f001';
const SLICED = '00000000-0000-4000-8000-00000000f002';

const confirmer = me({
  username: 'mittens',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'files.upload', 'files.confirm'],
});
const manager = me({
  username: 'tiger',
  permissions: [
    'printers.view',
    ...PRODUCTION_VIEWS,
    'files.upload',
    'files.confirm',
    'catalog.manage',
  ],
});
const viewer = me({ username: 'socks', permissions: ['printers.view', ...PRODUCTION_VIEWS] });

const handles = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ name: `handle_${i + 1}`, outline: null }));

/** "Wand handles x4" sliced again: the file the browser upload answers with. */
function upload(id: string, count: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    originalName: 'Wand handles x4.gcode',
    source: 'browser',
    sentBy: confirmer.id,
    sentByName: 'mittens',
    slicerEndpointId: null,
    sourcePrinterId: null,
    sourcePath: null,
    printRequested: false,
    slicerPlate: null,
    state: 'waiting',
    reasons: count === 4 ? [] : ['changed_objects'],
    analysis: {
      slicer: { family: 'prusa', name: 'OrcaSlicer', version: '2.2.0' },
      printTimeS: 8045,
      printer: {
        settingsId: 'Cat Tower 0.4',
        model: 'Cat Tower',
        variant: '0.4',
        nozzleDiametersMm: [0.4],
      },
      slots: [
        {
          slot: 0,
          profileName: 'Cat PLA Black',
          material: 'PLA',
          grams: 41.3,
          firstLayerBedC: 60,
          feed: 'tool',
        },
      ],
      pauseChanges: [],
      objects: handles(count),
      idexMode: null,
      repeats: null,
      thumbnail: { width: 300, height: 300, mediaType: 'image/png' },
    },
    proposal: {
      profileId: CAT_TOWER.id,
      plateId: WANDS,
      newPlateName: 'Wand handles x4',
      objectMap: handles(count).map((object) => ({
        object: object.name,
        partId: HANDLE,
        newPartName: null,
      })),
      mismatch: null,
    },
    versionId: null,
    createdAt: '2026-10-26T02:50:00.000Z',
    decidedAt: null,
    thumbnailUrl: `/api/uploads/${id}/thumbnail`,
    ...overrides,
  };
}

const candidates = {
  profiles: [
    { id: CAT_TOWER.id, name: 'Cat Tower 0.4', modelName: 'Cat Tower' },
    { id: KITTEN.id, name: 'Kitten Mini 0.6', modelName: 'Kitten Mini' },
  ],
  plates: [
    {
      id: WANDS,
      name: 'Wand handles x4',
      printerProfileId: CAT_TOWER.id,
      requiredTags: [],
      current: { number: 3, objects: handles(4).map((o) => ({ name: o.name, partId: HANDLE })) },
      nextNumber: 4,
    },
  ],
  parts: [{ id: HANDLE, name: 'Wand handle' }],
  filamentProfiles: [
    { id: BLACK, name: 'Cat PLA Black', printerProfileId: CAT_TOWER.id, material: 'PLA' },
  ],
};

const wandPlate = {
  id: WANDS,
  name: 'Wand handles x4',
  printerProfileId: CAT_TOWER.id,
  requiredTags: [],
  archived: false,
  currentVersionId: '00000000-0000-4000-8000-0000000f0003',
  versions: [3].map((number) => ({
    id: '00000000-0000-4000-8000-0000000f0003',
    number,
    createdAt: '2026-10-20T10:00:00Z',
    durationS: 8000,
    bedTempC: 60,
    yields: { [HANDLE]: 4 },
    slots: [{ slot: 0, filamentProfileId: BLACK, grams: 41, feed: 'tool' }],
    roles: [],
    hasFile: true,
    unmapped: [],
    pauseChanges: [],
  })),
};

interface Served {
  user?: Me;
  waiting?: ReturnType<typeof upload>[];
  /** What POST /api/uploads answers. */
  result?: unknown;
  imports?: unknown[];
  autoDistribute?: boolean;
  /** The products of the catalog. */
  products?: unknown[];
  /** The parts the form offers. */
  parts?: Array<{ id: string; name: string }>;
  /** A plate without a version that waits for the file of a filled bed. */
  empty?: { id: string; name: string };
}

function serve({
  user = confirmer,
  waiting = [],
  result,
  imports = [],
  autoDistribute = false,
  products = [],
  parts = candidates.parts,
  empty,
}: Served = {}) {
  const details = new Map<string, ReturnType<typeof upload>>(waiting.map((u) => [u.id, u]));
  let parted = { size: 0, offset: 0, state: 'receiving' };
  const sessionView = () => ({
    id: 's1',
    name: 'Wand handles x4.gcode',
    sizeBytes: parted.size,
    offsetBytes: parted.offset,
    partBytes: 8 * 1024 * 1024,
    state: parted.state,
    result: parted.state === 'done' ? { result } : null,
    error: null,
    expiresAt: '2026-10-26T04:00:00.000Z',
  });
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') {
      const values = {
        language: 'en',
        timeZone: 'UTC',
        filesAutoDistribute: autoDistribute ? 'on' : 'off',
      };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    if (path === '/api/imports') return { status: 200, body: imports };
    if (path === '/api/imports/job-1/cancel') return { status: 200, body: { id: 'job-1' } };
    if (['/api/notifications', '/api/printers', '/api/places', '/api/orders'].includes(path)) {
      return { status: 200, body: [] };
    }
    if (path === '/api/products') return { status: 200, body: products };
    if (path === '/api/parts') {
      return {
        status: 200,
        body: [
          {
            id: HANDLE,
            name: 'Wand handle',
            archived: false,
            imageId: null,
            roles: [{ id: 'r1', name: '', position: 0 }],
          },
        ],
      };
    }
    if (path === '/api/printer-profiles') return { status: 200, body: [CAT_TOWER, KITTEN] };
    if (path === '/api/plates') {
      const waits = { ...wandPlate, ...empty, versions: [], currentVersionId: null };
      return {
        status: 200,
        body: [wandPlate, ...(empty === undefined ? [] : [{ ...waits, waitsForFile: true }])],
      };
    }
    if (empty !== undefined && path === `/api/plates/${empty.id}/filled-bed`) {
      const objects = [{ name: 'handle', count: 1, partId: HANDLE }];
      const project = { plate: 1, plates: 1, sizeBytes: 1000 };
      const bed = { fileName: 'Wand Cat Tower 0.4', count: 4, objects, source: null, project };
      return { status: 200, body: bed };
    }
    if (path === '/api/uploads' && method === 'GET')
      return { status: 200, body: [...details.values()] };
    if (path === '/api/uploads/sessions' && method === 'POST') {
      parted = { size: (body as { sizeBytes: number }).sizeBytes, offset: 0, state: 'receiving' };
      return { status: 201, body: sessionView() };
    }
    if (path === '/api/upload-sessions/s1' && method === 'PATCH') {
      parted.offset += (body as { size: number }).size;
      return { status: 200, body: sessionView() };
    }
    if (path === '/api/upload-sessions/s1/finish') {
      parted.state = 'done';
      const answered = result as { kind: string; upload?: ReturnType<typeof upload> };
      if (answered.upload !== undefined) details.set(answered.upload.id, answered.upload);
      return { status: 202, body: { ...sessionView(), state: 'processing' } };
    }
    if (path === '/api/upload-sessions/s1') return { status: 200, body: sessionView() };
    if (path === '/api/uploads' && method === 'POST') {
      const answered = result as { kind: string; upload?: ReturnType<typeof upload> };
      if (answered.upload !== undefined) details.set(answered.upload.id, answered.upload);
      return { status: 201, body: { result } };
    }
    const one = /^\/api\/uploads\/([^/]+)(\/confirm|\/discard)?$/.exec(path);
    if (one !== null && one[2] === undefined) {
      const found = details.get(one[1] ?? '');
      return found === undefined
        ? { status: 404 }
        : {
            status: 200,
            body: {
              slicerLink: null,
              ...found,
              candidates: {
                ...candidates,
                parts,
                plates: [
                  ...candidates.plates,
                  ...(empty === undefined
                    ? []
                    : [{ ...candidates.plates[0], ...empty, current: null, nextNumber: 1 }]),
                ],
              },
            },
          };
    }
    if (one?.[2] === '/confirm') {
      details.delete(one[1] ?? '');
      return {
        status: 201,
        body: { ...wandPlate.versions[0], number: 4, plateId: WANDS, plateName: 'Wand handles x4' },
      };
    }
    if (one?.[2] === '/discard') {
      details.delete(one[1] ?? '');
      return { status: 204 };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  return render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

const gcode = () => new File(['; generated by OrcaSlicer 2.2.0\nG28\n'], 'Wand handles x4.gcode');

async function chooseFile(user: ReturnType<typeof userEvent.setup>) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error('no file input');
  await user.upload(input, gcode());
}

describe('files that need attention and linking a file', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('dropping a file opens the dialog with the proposed plate', async () => {
    const user = userEvent.setup();
    const fetch = serve({ result: { kind: 'waiting', upload: upload(UPLOAD, 4) } });
    renderAt('/plates', fetch);
    await screen.findByRole('button', { name: 'Upload a file' });
    await chooseFile(user);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(within(dialog).getByRole('combobox', { name: 'Plate' })).toHaveValue(
      'Wand handles x4: version 4',
    );
    const sent = fetch.calls.find((call) => call.method === 'POST' && call.path === '/api/uploads');
    expect(sent?.body).toMatchObject({ contentType: 'application/octet-stream' });
  });

  it('a file added on the page of an empty plate is linked to that plate', async () => {
    const user = userEvent.setup();
    const empty = { id: '00000000-0000-4000-8000-00000000c009', name: 'Wand ×4 – Cat Tower 0.4' };
    // By its objects alone the farm would take it for another plate.
    const fetch = serve({ result: { kind: 'waiting', upload: upload(UPLOAD, 4) }, empty });
    renderAt(`/plates/${empty.id}`, fetch);
    await screen.findByRole('button', { name: 'Add the sliced file' });
    await chooseFile(user);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(await within(dialog).findByRole('combobox', { name: 'Plate' })).toHaveValue(
      `${empty.name}: version 1`,
    );
    expect(within(dialog).getByText('This file becomes its first version.')).toBeInTheDocument();
    await user.click(await within(dialog).findByRole('button', { name: 'Create version 1' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirm = fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`);
    expect(confirm?.body).toMatchObject({ plate: { id: empty.id } });
  });

  it('a file larger than one part goes in parts and opens the dialog the same way', async () => {
    const user = userEvent.setup();
    const fetch = serve({ result: { kind: 'waiting', upload: upload(UPLOAD, 4) } });
    renderAt('/plates', fetch);
    await screen.findByRole('button', { name: 'Upload a file' });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error('no file input');
    const big = `; generated by OrcaSlicer 2.2.0\nG28\n${'; purr\n'.repeat(1_400_000)}`;
    await user.upload(input, new File([big], 'Wand handles x4.gcode'));
    await screen.findByRole('dialog', { name: 'Link the file' }, { timeout: 4000 });
    const parts = fetch.calls.filter((call) => call.method === 'PATCH');
    expect(parts.map((call) => call.body)).toEqual([
      { contentType: 'application/octet-stream', size: 8 * 1024 * 1024 },
      { contentType: 'application/octet-stream', size: big.length - 8 * 1024 * 1024 },
    ]);
    expect(fetch.calls.some((call) => call.method === 'POST' && call.path === '/api/uploads')).toBe(
      false,
    );
  });

  it('a correct guess confirms in one click', async () => {
    const user = userEvent.setup();
    const fetch = serve({ result: { kind: 'waiting', upload: upload(UPLOAD, 4) } });
    renderAt('/plates', fetch);
    await screen.findByRole('button', { name: 'Upload a file' });
    await chooseFile(user);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await user.click(await within(dialog).findByRole('button', { name: 'Create version 4' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirm = fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`);
    expect(confirm?.body).toEqual({
      profileId: CAT_TOWER.id,
      plate: { id: WANDS },
      objects: handles(4).map((o) => ({ object: o.name, partId: HANDLE })),
      slots: [{ slot: 0, filamentProfileId: BLACK, grams: 41.3, feed: 'tool' }],
      durationS: 8045,
      bedTempC: 60,
    });
  });

  it.each([
    [5, 'The file repeats the plate 5 times. The numbers are for one pass.'],
    [null, 'The file repeats the plate without end. The numbers are for one pass.'],
  ])('a file that repeats its plate says so (%s)', async (passes, sentence) => {
    const base = upload(UPLOAD, 4);
    const looped = {
      ...base,
      analysis: { ...base.analysis, repeats: { passes } },
    } as unknown as ReturnType<typeof upload>;
    renderAt(`/plates?link=${UPLOAD}`, serve({ waiting: [looped] }));
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(await within(dialog).findByText(sentence)).toBeVisible();
  });

  describe('the tick for code that takes the parts off', () => {
    const TICK = { name: 'The code clears the plate itself' };
    const looped = () => {
      const base = upload(UPLOAD, 4);
      return {
        ...base,
        analysis: { ...base.analysis, repeats: { passes: 5 } },
      } as unknown as ReturnType<typeof upload>;
    };
    const confirmed = (fetch: ReturnType<typeof serve>) =>
      fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`)?.body;

    it('is off, and goes with the file once ticked', async () => {
      const user = userEvent.setup();
      const fetch = serve({ user: manager, waiting: [looped()] });
      renderAt(`/plates?link=${UPLOAD}`, fetch);
      const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
      const tick = await within(dialog).findByRole('checkbox', TICK);
      expect(tick).not.toBeChecked();
      await waitFor(() => expect(within(dialog).getByRole('checkbox', TICK)).toBeEnabled());
      await user.click(within(dialog).getByRole('checkbox', TICK));
      await user.click(within(dialog).getByRole('button', { name: 'Create version 4' }));
      await waitFor(() => expect(confirmed(fetch)).toMatchObject({ clearsItself: true }));
    });

    it('left alone, changes nothing about the plate', async () => {
      const user = userEvent.setup();
      const fetch = serve({ waiting: [looped()] });
      renderAt(`/plates?link=${UPLOAD}`, fetch);
      const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
      await user.click(await within(dialog).findByRole('button', { name: 'Create version 4' }));
      await waitFor(() => expect(confirmed(fetch)).toBeDefined());
      expect(confirmed(fetch)).not.toHaveProperty('clearsItself');
    });

    it('is not for someone who may not manage the catalog to press on a plate that exists', async () => {
      const fetch = serve({ user: confirmer, waiting: [looped()] });
      renderAt(`/plates?link=${UPLOAD}`, fetch);
      const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
      expect(await within(dialog).findByRole('checkbox', TICK)).toBeDisabled();
    });

    it('is not there for a file that prints its plate once', async () => {
      renderAt(`/plates?link=${UPLOAD}`, serve({ waiting: [upload(UPLOAD, 4)] }));
      const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
      await within(dialog).findByRole('button', { name: 'Create version 4' });
      expect(within(dialog).queryByRole('checkbox', TICK)).toBeNull();
    });
  });

  it('a file from a slicer plate names it and remembers the link unless unticked', async () => {
    const user = userEvent.setup();
    const fromSlicer = upload(UPLOAD, 4, {
      source: 'slicer',
      slicerPlate: { projectName: 'Cat wand', plateKey: '#1', remember: false, newPlateName: null },
      slicerLink: {
        id: '00000000-0000-4000-8000-00000000b001',
        plateId: WANDS,
        plateName: 'Wand handles x4',
      },
    });
    const fetch = serve({ result: { kind: 'waiting', upload: fromSlicer } });
    renderAt('/plates', fetch);
    await screen.findByRole('button', { name: 'Upload a file' });
    await chooseFile(user);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(within(dialog).getByText('From plate 1 of Cat wand')).toBeInTheDocument();
    const box = within(dialog).getByRole('checkbox', { name: 'Remember for this slicer plate' });
    expect(box).toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Remove the link' })).toBeInTheDocument();
    await user.click(box);
    await user.click(within(dialog).getByRole('button', { name: 'Create version 4' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirm = fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`);
    expect(confirm?.body).toMatchObject({ rememberSlicerPlate: false });
  });

  /** A file of new parts for no plate yet. */
  function freshUpload(names: string[], newPartName: (name: string) => string) {
    const base = upload(UPLOAD, 4);
    return {
      ...base,
      analysis: { ...base.analysis, objects: names.map((name) => ({ name, outline: null })) },
      proposal: {
        ...base.proposal,
        plateId: null,
        newPlateName: 'mouse-set',
        objectMap: names.map((object) => ({
          object,
          partId: null,
          newPartName: newPartName(object),
        })),
      },
    } as unknown as ReturnType<typeof upload>;
  }

  it('a file the server found no plate for is a new plate, even when one has its name', async () => {
    const user = userEvent.setup();
    const fresh = freshUpload(['bell'], () => 'Bell');
    const named = {
      ...fresh,
      proposal: { ...fresh.proposal, newPlateName: 'Wand handles x4' },
    } as unknown as ReturnType<typeof upload>;
    const fetch = serve({ waiting: [named] });
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await user.click(await within(dialog).findByRole('button', { name: 'Create the plate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirm = fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`);
    expect(confirm?.body).toMatchObject({ plate: { name: 'Bell x1' } });
  });

  it('objects named by a number share the new part above them', async () => {
    const user = userEvent.setup();
    const fetch = serve({ waiting: [freshUpload(['handle', '2', '3'], () => 'Handle')] });
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(
      (await within(dialog).findAllByText('As the row above: the object’s name is only a number.'))
        .length,
    ).toBe(2);
    await user.click(within(dialog).getByRole('button', { name: 'Create the plate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirm = fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`);
    expect(confirm?.body).toMatchObject({
      plate: { name: 'Handle x3', requiredTags: [] },
      objects: ['handle', '2', '3'].map((object) => ({ object, newPart: { name: 'Handle' } })),
    });
  });

  it('lists the parts of a row by product, with the choices that are no part of the farm on top', async () => {
    const user = userEvent.setup();
    const product = (name: string, ...partIds: string[]) => ({
      id: name,
      name,
      customerId: null,
      imageId: null,
      archived: false,
      lines: partIds.map((partId) => ({ partId, quantity: 1, margin: null })),
    });
    const names = ['cap_1', 'cap_2', 'tail_1'];
    const fetch = serve({
      waiting: [freshUpload(names, (name) => (name === 'tail_1' ? 'Tail' : 'Cap'))],
      parts: [
        { id: 'mouse-lid', name: 'Lid' },
        { id: 'wand-lid', name: 'Lid' },
        { id: 'pom-pom', name: 'Pom-pom' },
      ],
      products: [product('Cat wand', 'wand-lid'), product('Laser mouse', 'mouse-lid')],
    });
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    const field = await within(dialog).findByRole('button', { name: /Part for cap/ });
    await user.click(field);
    const list = await screen.findByRole('listbox');
    expect(
      within(list)
        .getAllByRole('group')
        .map((group) => group.textContent),
    ).toEqual([
      'New part…Not a part',
      'New parts of this fileTail',
      'Cat wandLid ×2',
      'Laser mouseLid ×2',
      'No productPom-pom ×2',
    ]);
    await user.click(within(list).getAllByRole('option', { name: 'Lid ×2' })[1] as Element);
    expect(field).toHaveTextContent('Lid ×2 · Laser mouse');
    await user.click(within(dialog).getByRole('button', { name: 'Create the plate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirm = fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`);
    expect(confirm?.body).toMatchObject({
      objects: [
        { object: 'cap_1', partId: 'mouse-lid' },
        { object: 'cap_2', partId: 'mouse-lid' },
        { object: 'tail_1', newPart: { name: 'Tail' } },
      ],
    });
  });

  /** Six objects named by a number only, in a row on the bed: three handles, then three clips. */
  function sixOnTheBed(partOf: (index: number) => string) {
    const names = ['object_1', 'object_2', 'object_3', 'object_4', 'object_5', 'object_6'];
    const base = freshUpload(names, (name) => partOf(names.indexOf(name)));
    return {
      ...base,
      analysis: {
        ...base.analysis,
        objects: names.map((name, index) => ({
          name,
          outline: [
            [20 + index * 30, 20],
            [40 + index * 30, 20],
            [40 + index * 30, 60],
            [20 + index * 30, 60],
          ],
        })),
      },
    } as unknown as ReturnType<typeof upload>;
  }

  it('objects picked on the bed get a row and a part of their own', async () => {
    const user = userEvent.setup();
    const fetch = serve({ waiting: [sixOnTheBed(() => 'Wand handle')] });
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(await within(dialog).findByText('On the bed: 1–6')).toBeTruthy();
    for (const number of [4, 5, 6]) {
      await user.click(within(dialog).getByRole('button', { name: `Object ${number}` }));
    }
    await user.click(within(dialog).getByRole('button', { name: 'Give them a row' }));
    expect(within(dialog).getByText('On the bed: 1–3')).toBeTruthy();
    expect(within(dialog).getByText('Picked on the bed: 4–6')).toBeTruthy();
    const names = within(dialog).getAllByRole('textbox', { name: 'Name of the new part' });
    expect(names).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: /Part for object_4 … object_6/ }));
    await user.click(screen.getByRole('option', { name: 'New part…' }));
    const second = within(dialog).getAllByRole('textbox', { name: 'Name of the new part' })[1];
    if (second === undefined) throw new Error('No name field for the picked row');
    await user.type(second, 'Feather clip');
    await user.click(within(dialog).getByRole('button', { name: 'Create the plate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirm = fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`);
    expect(confirm?.body).toMatchObject({
      objects: [
        { object: 'object_1', newPart: { name: 'Wand handle' } },
        { object: 'object_2', newPart: { name: 'Wand handle' } },
        { object: 'object_3', newPart: { name: 'Wand handle' } },
        { object: 'object_4', newPart: { name: 'Feather clip' } },
        { object: 'object_5', newPart: { name: 'Feather clip' } },
        { object: 'object_6', newPart: { name: 'Feather clip' } },
      ],
    });
  });

  it('opens with the rows a version linked on the bed had, and puts them back', async () => {
    const user = userEvent.setup();
    const fetch = serve({
      waiting: [sixOnTheBed((index) => (index < 3 ? 'Wand handle' : 'Feather clip'))],
    });
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(await within(dialog).findByText('Picked on the bed: 4–6')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Put back' }));
    expect(within(dialog).getByText('On the bed: 1–6')).toBeTruthy();
    expect(within(dialog).queryByText(/Picked on the bed/)).toBeNull();
  });

  it('a new product takes the file’s parts with their ratio', async () => {
    const user = userEvent.setup();
    const names = ['mouse_1', 'mouse_2', 'ear_1', 'ear_2', 'ear_3', 'ear_4'];
    const fetch = serve({
      user: manager,
      waiting: [freshUpload(names, (name) => (name.startsWith('ear') ? 'Ear' : 'Shell'))],
    });
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await user.click(
      await within(dialog).findByRole('button', { name: 'New product from these parts' }),
    );
    const product = within(dialog).getByRole('combobox', { name: 'Product' });
    await user.clear(product);
    await user.type(product, 'Laser mouse');
    await user.keyboard('{Tab}');
    await user.click(within(dialog).getByRole('radio', { name: /kit x2/ }));
    await user.click(
      within(dialog).getByRole('button', { name: 'Create the product and the plate' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const confirm = fetch.calls.find((call) => call.path === `/api/uploads/${UPLOAD}/confirm`);
    expect(confirm?.body).toMatchObject({
      plate: { name: 'Laser mouse – kit x2' },
      products: [
        {
          product: { name: 'Laser mouse' },
          lines: [
            { part: { newPart: 'Shell' }, quantity: 1 },
            { part: { newPart: 'Ear' }, quantity: 2 },
          ],
        },
      ],
    });
  });

  it('a person without catalog.manage cannot make a product', async () => {
    const fetch = serve({ waiting: [freshUpload(['mouse_1'], () => 'Shell')] });
    renderAt(`/plates?link=${UPLOAD}`, fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    await within(dialog).findByRole('button', { name: 'Create the plate' });
    expect(
      within(dialog).queryByRole('button', { name: 'New product from these parts' }),
    ).toBeNull();
  });

  it('four handle objects show as four handles', async () => {
    renderAt(`/plates?link=${UPLOAD}`, serve({ waiting: [upload(UPLOAD, 4)] }));
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(await within(dialog).findByText('handle_1 … handle_4')).toBeVisible();
    expect(within(dialog).getByText('4 objects with the same name')).toBeVisible();
    expect(within(dialog).getByRole('button', { name: /Wand handle ×4/ })).toBeVisible();
  });

  it('five handles where version 3 had four shows the hint', async () => {
    renderAt(`/plates?link=${UPLOAD}`, serve({ waiting: [upload(UPLOAD, 5)] }));
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(
      await within(dialog).findByText('Version 3 had 4 of them. This file has 5.'),
    ).toBeVisible();
  });

  it('the dialog shows the file’s thumbnail', async () => {
    renderAt(`/plates?link=${UPLOAD}`, serve({ waiting: [upload(UPLOAD, 4)] }));
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    const picture = await within(dialog).findByRole('img', { name: 'The file’s thumbnail' });
    expect(picture).toHaveAttribute('src', `/api/uploads/${UPLOAD}/thumbnail`);
  });

  it('a mismatch shows "sliced for Kitten Mini 0.6, sent through Cat Tower 0.4"', async () => {
    const mismatched = upload(UPLOAD, 4, {
      source: 'slicer',
      reasons: ['profile_mismatch'],
      proposal: {
        ...upload(UPLOAD, 4).proposal,
        mismatch: { slicedFor: 'Kitten Mini 0.6', sentThrough: 'Cat Tower 0.4' },
      },
    });
    renderAt('/plates', serve({ waiting: [mismatched] }));
    expect(
      await screen.findByText('Sliced for Kitten Mini 0.6, sent through Cat Tower 0.4.'),
    ).toBeVisible();
    expect(screen.getByText('other printer profile')).toBeVisible();
  });

  it('a file imported from a printer says which printer it came from', async () => {
    const imported = upload(UPLOAD, 4, {
      source: 'printer',
      sentByName: 'whiskers',
      reasons: ['profile_mismatch'],
      proposal: {
        ...upload(UPLOAD, 4).proposal,
        mismatch: { slicedFor: 'Kitten Mini 0.6', sentThrough: 'Cat Tower 0.4', takenFrom: 'Luna' },
      },
    });
    renderAt('/plates', serve({ waiting: [imported] }));
    expect(
      await screen.findByText('Sliced for Kitten Mini 0.6, taken from Luna (Cat Tower 0.4).'),
    ).toBeVisible();
    expect(screen.getByText(/^Imported by whiskers/)).toBeVisible();
  });

  it('a file from a slicer address names its owner', async () => {
    const sliced = upload(UPLOAD, 4, { source: 'slicer', sentByName: 'ginger' });
    renderAt('/plates', serve({ waiting: [sliced] }));
    expect(
      await screen.findByText(/^From the slicer, through the Cat Tower 0\.4 address, by ginger, /),
    ).toBeVisible();
  });

  it('a file from a printer can be linked and sent on, or only linked', async () => {
    const user = userEvent.setup();
    const imported = upload(UPLOAD, 4, { source: 'printer' });
    renderAt(
      '/plates',
      serve({
        user: me({ ...confirmer, permissions: [...confirmer.permissions, 'files.distribute'] }),
        waiting: [imported],
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Link…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(within(dialog).getByRole('button', { name: 'Link only' })).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Link and distribute…' })).toBeVisible();
  });

  it('with automatic distribution on the dialog has one button', async () => {
    const user = userEvent.setup();
    const imported = upload(UPLOAD, 4, { source: 'printer' });
    renderAt(
      '/plates',
      serve({
        user: me({ ...confirmer, permissions: [...confirmer.permissions, 'files.distribute'] }),
        waiting: [imported],
        autoDistribute: true,
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Link…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link the file' });
    expect(within(dialog).getByRole('button', { name: 'Link' })).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: 'Link only' })).toBeNull();
    expect(within(dialog).getByText(/goes to the other printers by itself/)).toBeVisible();
  });

  it('a file still on its way from a printer shows its bar and can be stopped', async () => {
    const user = userEvent.setup();
    const answers = serve({
      imports: [
        {
          id: 'job-1',
          printerId: 'p1',
          printerName: 'Luna',
          path: 'post-tower-final.gcode',
          name: 'post-tower-final.gcode',
          state: 'running',
          sentBytes: 165_000_000,
          totalBytes: 412_000_000,
          startedAt: new Date(clock.now().getTime() - 120_000).toISOString(),
          endedAt: null,
          result: null,
          error: null,
        },
      ],
    });
    renderAt('/plates', answers);
    expect(await screen.findByText('post-tower-final.gcode')).toBeVisible();
    expect(screen.getByText('Taking it from Luna')).toBeVisible();
    expect(screen.getByText(/165 MB \/ 412 MB, 1\.4 MB\/s/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(answers.calls.some((call) => call.path === '/api/imports/job-1/cancel')).toBe(true),
    );
  });

  it('the badge counts waiting uploads for a confirmer only', async () => {
    const waiting = [upload(UPLOAD, 4), upload(SLICED, 5)];
    const { unmount } = renderAt('/plates', serve({ waiting }));
    const nav = await screen.findAllByRole('link', { name: /^Plates/ });
    await waitFor(() => expect(nav[0]).toHaveAccessibleName('Plates, 2 files need attention'));
    unmount();
    renderAt('/plates', serve({ user: viewer, waiting }));
    const plain = await screen.findAllByRole('link', { name: /^Plates/ });
    expect(plain[0]).toHaveAccessibleName('Plates');
    expect(await screen.findByText('Files that need attention')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Link…' })).toBeNull();
  });

  it('a byte-identical file says this is version 3 already', async () => {
    const user = userEvent.setup();
    renderAt(
      '/plates',
      serve({ result: { kind: 'already', plateName: 'Wand handles x4', versionNumber: 3 } }),
    );
    await screen.findByRole('button', { name: 'Upload a file' });
    await chooseFile(user);
    const dialog = await screen.findByRole('dialog', { name: 'This is version 3 already' });
    expect(within(dialog).getByText(/exactly the one version 3 was made from/)).toBeVisible();
  });

  it('an upload sent with Upload and print offers Link and print', async () => {
    renderAt(
      '/plates',
      serve({ waiting: [upload(UPLOAD, 5, { source: 'slicer', printRequested: true })] }),
    );
    expect(await screen.findByRole('button', { name: 'Link and print…' })).toBeVisible();
    expect(screen.getByText('sent with “Upload and print”')).toBeVisible();
  });

  it('discarding asks once', async () => {
    const user = userEvent.setup();
    const fetch = serve({ waiting: [upload(UPLOAD, 4)] });
    renderAt('/plates', fetch);
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    const ask = await screen.findByRole('dialog', { name: 'Discard Wand handles x4.gcode?' });
    await user.click(within(ask).getByRole('button', { name: 'Discard the file' }));
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === `/api/uploads/${UPLOAD}/discard`)).toBe(true),
    );
  });

  it('no Ukrainian string says «пластина»', () => {
    expect(JSON.stringify(ukrainian).toLowerCase()).not.toContain('пластин');
  });
});
