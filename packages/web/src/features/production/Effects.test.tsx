import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, PRODUCTION_VIEWS, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { FilamentsView } from './FilamentsView.tsx';
import { type FilamentSection, filamentsSearch } from './filamentSections.ts';

const clock = new FakeClock(TEST_NOW);
const MATTE = '00000000-0000-4000-8000-00000000d001';
const GLOW = '00000000-0000-4000-8000-00000000d002';
const SUN = '00000000-0000-4000-8000-00000000d003';
const ORANGE = '00000000-0000-4000-8000-00000000e001';

const manager = [...PRODUCTION_VIEWS, 'catalog.manage', 'filaments.map'];

interface Effect {
  id: string;
  builtin: string | null;
  name: string | null;
  otherNames: string[];
  filamentIds: string[];
  deleted?: boolean;
}

function filament(id: string, name: string, effect: Effect | null = null) {
  return {
    id,
    name,
    vendor: 'Whisker Works',
    material: 'PLA',
    colourHex: 'ff8800',
    multiColourHexes: null,
    multiColourKind: null,
    namedColour: null,
    effect: effect === null ? null : { id: effect.id, builtin: effect.builtin, name: effect.name },
    ordinary: false,
  };
}

function serve({
  permissions = manager,
  refuse,
}: {
  permissions?: string[];
  /** What the delete of an effect or a colour answers instead of deleting. */
  refuse?: object;
} = {}) {
  let effects: Effect[] = [
    { id: MATTE, builtin: 'matte', name: null, otherNames: ['matt'], filamentIds: ['1'] },
    { id: GLOW, builtin: 'glow', name: null, otherNames: [], filamentIds: ['2'] },
    { id: SUN, builtin: null, name: 'Sun', otherNames: [], filamentIds: [] },
    { id: 'gone', builtin: null, name: 'Rusty', otherNames: [], filamentIds: [], deleted: true },
  ];
  const colour = { id: ORANGE, name: 'orange', hex: '#ff8800', otherNames: [], filamentIds: [] };
  const oldColour = { ...colour, id: 'old', name: 'amber', deleted: true };
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/settings') {
      const values = { language: 'en', timeZone: 'UTC' };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    if (path === '/api/filament-effects' && method === 'POST') {
      const sent = body as Pick<Effect, 'name' | 'otherNames'>;
      const made: Effect = { id: 'new', builtin: null, filamentIds: [], ...sent };
      effects = [...effects, made];
      return { status: 201, body: made };
    }
    if (path === '/api/filament-effects') return { status: 200, body: effects };
    const one = /^\/api\/filament-effects\/(.+)$/.exec(path)?.[1];
    if (one !== undefined && method === 'DELETE') {
      if (refuse !== undefined) return { status: 409, body: refuse };
      effects = effects.filter((effect) => effect.id !== one);
      return { status: 204 };
    }
    if (one !== undefined && method === 'PATCH') {
      effects = effects.map((effect) =>
        effect.id === one ? { ...effect, ...(body as object) } : effect,
      );
      return { status: 200, body: effects.find((effect) => effect.id === one) };
    }
    const marked = /^\/api\/filaments\/(.+)\/effect$/.exec(path)?.[1];
    if (marked !== undefined && method === 'PUT') {
      const { effectId } = body as { effectId: string | null };
      effects = effects.map((effect) => ({
        ...effect,
        filamentIds: [
          ...effect.filamentIds.filter((id) => id !== marked),
          ...(effect.id === effectId ? [marked] : []),
        ],
      }));
      return { status: 200, body: { effect: null, ordinary: effectId === null } };
    }
    if (path === '/api/named-colours') return { status: 200, body: [colour, oldColour] };
    if (path === `/api/named-colours/${ORANGE}` && method === 'DELETE') {
      return refuse === undefined ? { status: 204 } : { status: 409, body: refuse };
    }
    if (path === `/api/named-colours/${ORANGE}/filaments/3`) {
      return { status: 200, body: { ...colour, filamentIds: ['3'] } };
    }
    if (path === '/api/spoolman/filaments') {
      const of = (id: string) => effects.find((effect) => effect.filamentIds.includes(id)) ?? null;
      const filaments = [
        filament('1', 'Tabby Matte Orange', of('1')),
        filament('2', 'Tabby Glow Orange', of('2')),
        filament('3', 'Tabby Orange', of('3')),
      ];
      return { status: 200, body: { spoolman: 'available', total: 3, filaments } };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function show(fetch: ReturnType<typeof serve>, section: FilamentSection = 'effects') {
  renderInApp(<FilamentsView section={section} onSectionChange={() => {}} />, { clock, fetch });
}

const card = async (name: string) =>
  within(
    (await screen.findByRole('heading', { level: 2, name })).closest('article') as HTMLElement,
  );

const writes = (fetch: ReturnType<typeof serve>) =>
  fetch.calls.filter((call) => call.method !== 'GET');

describe('the Effects section', () => {
  it('has an address of its own', () => {
    expect(filamentsSearch({ section: 'effects' })).toEqual({ section: 'effects' });
  });

  it('lists every effect with its other names and filaments', async () => {
    show(serve());
    const matte = await card('Matte');
    expect(await matte.findByText('Tabby Matte Orange')).toBeVisible();
    expect(matte.getByText('Other names: matt')).toBeVisible();
    expect((await card('Sun')).queryByText(/Tabby/)).toBeNull();
    // A deleted effect only gives old orders its name.
    expect(screen.queryByText(/Rusty/)).toBeNull();
  });

  it('adds an effect', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    show(fetch);
    await user.click(await screen.findByRole('button', { name: 'Add an effect' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add an effect' }));
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Photochromic');
    await user.type(dialog.getByRole('textbox', { name: 'Other names' }), 'uv change, uv');
    await user.click(dialog.getByRole('button', { name: 'Add an effect' }));
    await card('Photochromic');
    expect(writes(fetch)).toEqual([
      {
        method: 'POST',
        path: '/api/filament-effects',
        body: { name: 'Photochromic', otherNames: ['uv change', 'uv'] },
      },
    ]);
  });

  it('a built-in effect saved under its shown name keeps its name in every language', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    show(fetch);
    await user.click((await card('Matte')).getByRole('button', { name: 'Change Matte' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Change the effect' }));
    expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Matte');
    await user.type(dialog.getByRole('textbox', { name: 'Other names' }), ', velvet');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(writes(fetch)[0]?.body).toEqual({ name: null, otherNames: ['matt', 'velvet'] }),
    );
  });

  it('renames a built-in effect for everybody', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    show(fetch);
    await user.click((await card('Glow')).getByRole('button', { name: 'Change Glow' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Change the effect' }));
    const name = dialog.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Night light');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await card('Night light');
    expect(writes(fetch)[0]?.body).toMatchObject({ name: 'Night light' });
  });

  it('deletes an effect', async () => {
    const user = userEvent.setup();
    show(serve());
    await user.click((await card('Sun')).getByRole('button', { name: 'Change Sun' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Change the effect' }));
    await user.click(dialog.getByRole('button', { name: 'Delete effect' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Sun' })).toBeNull());
  });

  it.each([
    [
      { order: { id: 'o1', name: 'Oak wands' }, queue: null },
      'The order “Oak wands” still asks for this effect.',
    ],
    [
      { order: null, queue: { id: 'q1', name: null, preset: 'night' } },
      'A row of the queue “Night” still asks for this effect.',
    ],
  ])('says what keeps an effect from being deleted', async (usage, text) => {
    const user = userEvent.setup();
    show(serve({ refuse: { error: 'in use', code: 'filament_effect_in_use', usage } }));
    await user.click((await card('Sun')).getByRole('button', { name: 'Change Sun' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Change the effect' }));
    await user.click(dialog.getByRole('button', { name: 'Delete effect' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(text);
  });

  it.each([
    [
      { order: { id: 'o1', name: 'Oak wands' }, queue: null },
      'The order “Oak wands” still asks for this colour.',
    ],
    [
      { order: null, queue: { id: 'q1', name: null, preset: 'night' } },
      'A row of the queue “Night” still asks for this colour.',
    ],
  ])('says what keeps a colour from being deleted', async (usage, text) => {
    const user = userEvent.setup();
    show(serve({ refuse: { error: 'in use', code: 'named_colour_in_use', usage } }), 'colours');
    await user.click((await card('orange')).getByRole('button', { name: 'Change orange' }));
    expect(screen.queryByText(/amber/)).toBeNull();
    const dialog = within(await screen.findByRole('dialog', { name: 'Change the colour' }));
    await user.click(dialog.getByRole('button', { name: 'Delete colour' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(text);
  });

  it('linking a filament of another effect moves it here', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    show(fetch);
    await user.click((await card('Sun')).getByRole('button', { name: 'Link a filament' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Link filaments to Sun' }));
    const glowing = await dialog.findByRole('checkbox', { name: /Tabby Glow Orange/ });
    // The list says the effect a filament has now.
    expect(glowing.closest('label')).toHaveTextContent('no colour name · Glow');
    await user.click(glowing);
    await user.click(dialog.getByRole('button', { name: 'Link 1 filament' }));
    expect(await (await card('Sun')).findByText('Tabby Glow Orange')).toBeVisible();
    await waitFor(async () =>
      expect((await card('Glow')).queryByText('Tabby Glow Orange')).toBeNull(),
    );
    expect(writes(fetch)).toEqual([
      { method: 'PUT', path: '/api/filaments/2/effect', body: { effectId: SUN } },
    ]);
  });

  it('unlinking a filament makes it ordinary', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    show(fetch);
    const unlink = await (await card('Matte')).findByRole('button', {
      name: 'Unlink Tabby Matte Orange',
    });
    await user.click(unlink);
    await waitFor(async () =>
      expect((await card('Matte')).queryByText('Tabby Matte Orange')).toBeNull(),
    );
    expect(writes(fetch)).toEqual([
      { method: 'PUT', path: '/api/filaments/1/effect', body: { effectId: null } },
    ]);
  });

  it('only shows the effects to a person who may change nothing', async () => {
    show(serve({ permissions: PRODUCTION_VIEWS }));
    const matte = await card('Matte');
    await matte.findByText('Tabby Matte Orange');
    expect(matte.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add an effect' })).toBeNull();
  });
});

describe('Name it', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Name it: Tabby Orange' }));
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Name the colour of Tabby Orange' }),
    );
    await user.click(dialog.getByRole('button', { name: /Named colour/ }));
    await user.click(await screen.findByRole('option', { name: 'orange' }));
    return dialog;
  };
  const linked = { method: 'PUT', path: `/api/named-colours/${ORANGE}/filaments/3`, body: null };

  it('gives a colour and an effect at once', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    show(fetch, 'colours');
    const dialog = await open(user);
    await user.click(dialog.getByRole('button', { name: /Effect/ }));
    await user.click(await screen.findByRole('option', { name: 'Glow' }));
    await user.click(dialog.getByRole('button', { name: 'Name it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(fetch)).toEqual([
      expect.objectContaining({ path: linked.path }),
      { method: 'PUT', path: '/api/filaments/3/effect', body: { effectId: GLOW } },
    ]);
  });

  it('stores no effect when it is left alone', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    show(fetch, 'colours');
    const dialog = await open(user);
    await user.click(dialog.getByRole('button', { name: 'Name it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(fetch).map((call) => call.path)).toEqual([linked.path]);
  });
});
