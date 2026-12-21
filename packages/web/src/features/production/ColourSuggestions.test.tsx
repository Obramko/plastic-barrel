import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { fakeFetch, me, PRODUCTION_VIEWS, TEST_NOW } from '../../test/fixtures.ts';
import { mergeChoices } from './ColourSuggestionsDialog.tsx';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const BLACK = '00000000-0000-4000-8000-000000000001';
const KHAKI = '00000000-0000-4000-8000-000000000002';
const COYOTE = '00000000-0000-4000-8000-0000000000c9';
const GLOW = '00000000-0000-4000-8000-0000000000e1';
const MATTE = '00000000-0000-4000-8000-0000000000e2';

const manager = me({
  username: 'tabby',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'catalog.manage', 'filaments.map'],
});
const operator = me({
  username: 'tom',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'filaments.map'],
});

function filament(id: string, name: string, colourHex: string) {
  return {
    id,
    name,
    vendor: 'Whisker Works',
    material: 'PETG',
    colourHex,
    multiColourHexes: null,
    multiColourKind: null,
    namedColour: null,
    effect: null,
    ordinary: false,
  };
}

const FILAMENTS = [
  filament('1', 'Whiskers Black', '#141414'),
  filament('2', 'Laser Mouse Bottle', '#2e5a3a'),
  filament('3', 'Tabby Coyote', '#81613c'),
  filament('4', 'Whiskers Coyote', '#81613c'),
  filament('5', 'Calico Dual', '#d08040'),
];

const COLOURS = [
  { id: BLACK, name: 'Black', hex: '#000000', otherNames: ['чорний'], filamentIds: [] },
  { id: KHAKI, name: 'Khaki', hex: '#8f8456', otherNames: [], filamentIds: [] },
];

const EFFECTS = [
  { id: GLOW, builtin: 'glow', name: null, otherNames: [], filamentIds: [] },
  { id: MATTE, builtin: 'matte', name: null, otherNames: [], filamentIds: [] },
];

const signal = (
  source: 'word' | 'hex' | 'ai',
  colourId: string | null,
  extra: { newColour?: string; word?: string } = {},
) => ({ source, colourId, newColour: extra.newColour ?? null, word: extra.word ?? null });

const SUGGESTIONS = {
  rows: [
    {
      filamentId: '1',
      suggestion: { colourId: BLACK, newColour: null },
      signals: [signal('word', BLACK, { word: 'Black' }), signal('hex', BLACK)],
      ticked: true,
      allowedColourIds: [BLACK, KHAKI],
      effect: null,
    },
    {
      filamentId: '2',
      suggestion: { colourId: KHAKI, newColour: null },
      signals: [signal('hex', KHAKI)],
      ticked: false,
      allowedColourIds: [BLACK, KHAKI],
      effect: null,
    },
    {
      filamentId: '3',
      suggestion: { colourId: null, newColour: 'coyote' },
      signals: [signal('ai', null, { newColour: 'coyote' })],
      ticked: false,
      allowedColourIds: [BLACK, KHAKI],
      effect: null,
    },
    {
      filamentId: '4',
      suggestion: { colourId: null, newColour: 'coyote' },
      signals: [signal('ai', null, { newColour: 'coyote' })],
      ticked: false,
      allowedColourIds: [BLACK, KHAKI],
      effect: null,
    },
  ],
  newColours: [{ key: 'coyote', name: 'Coyote', hex: '#81613c', filamentIds: ['3', '4'] }],
  withoutSuggestion: [
    { filamentId: '5', allowedColourIds: [BLACK, KHAKI], effect: null, ticked: false },
  ],
  coloured: [],
  newEffects: [] as { key: string; name: string }[],
  ai: {
    state: 'answered',
    connection: 'Solar Mini (Kilo)',
    reason: null,
    serving: 'Solar Mini (Kilo)',
    unchecked: 0,
  },
};

/** The built-in matcher's answer: the word and hex rows, no AI rows yet. */
const BUILT_IN = {
  ...SUGGESTIONS,
  rows: SUGGESTIONS.rows.slice(0, 2),
  newColours: [],
  withoutSuggestion: ['3', '4', '5'].map((filamentId) => ({
    filamentId,
    allowedColourIds: [BLACK, KHAKI],
    effect: null,
    ticked: false,
  })),
  ai: {
    state: 'not_used',
    connection: null,
    reason: null,
    serving: 'Solar Mini (Kilo)',
    unchecked: 0,
  },
};

function serve(
  user: Me,
  links?: (body: unknown) => { status: number; body?: unknown },
  aiAnswers: unknown[] = [SUGGESTIONS],
  builtIn: unknown = BUILT_IN,
  colours: unknown[] = COLOURS,
) {
  const settings = {
    farm: { language: 'en', timeZone: 'UTC' },
    mine: {},
    effective: { language: 'en', timeZone: 'UTC' },
  };
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') return { status: 200, body: settings };
    if (['/api/printers', '/api/notifications', '/api/places'].includes(path)) {
      return { status: 200, body: [] };
    }
    if (path === '/api/named-colours') return { status: 200, body: colours };
    if (path === '/api/filament-effects') return { status: 200, body: EFFECTS };
    if (path === '/api/spoolman/filaments') {
      const all = query.get('colour') === 'none' ? FILAMENTS : FILAMENTS;
      return { status: 200, body: { spoolman: 'available', total: all.length, filaments: all } };
    }
    if (path === '/api/filaments/colour-suggestions' && method === 'POST') {
      if ((body as { ai: boolean }).ai) {
        return { status: 200, body: aiAnswers.length > 1 ? aiAnswers.shift() : aiAnswers[0] };
      }
      return { status: 200, body: builtIn };
    }
    if (path === '/api/filaments/colour-links' && method === 'POST' && links !== undefined) {
      return links(body);
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(fetch: typeof globalThis.fetch, path = '/filaments') {
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

async function openDialog() {
  await userEvent.click(await screen.findByRole('button', { name: 'Suggest colours and effects' }));
  return screen.findByRole('dialog', { name: 'Suggested colours and effects' });
}

describe('colour suggestions', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  it('lists suggestions with their signals, ticking only those two signals agree on', async () => {
    renderAt(serve(manager));
    const dialog = await openDialog();
    expect(await within(dialog).findByText(/word “Black” · hex/)).toBeTruthy();
    expect(within(dialog).getByRole('checkbox', { name: 'Apply to Whiskers Black' })).toBeChecked();
    expect(
      within(dialog).getByRole('checkbox', { name: 'Apply to Laser Mouse Bottle' }),
    ).not.toBeChecked();
    const bare = within(dialog).getByRole('region', {
      name: 'No colour suggestion for 1 filament',
    });
    expect(within(bare).getByRole('checkbox', { name: 'Apply to Calico Dual' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Apply selected (1)' })).toBeEnabled();
  });

  it('ticks a row the person changes, and renames a new colour in that row only', async () => {
    const sent: unknown[] = [];
    renderAt(
      serve(manager, (body) => {
        sent.push(body);
        return { status: 200, body: { results: [], colours: COLOURS } };
      }),
    );
    const dialog = await openDialog();
    await userEvent.click(
      await within(dialog).findByRole('checkbox', { name: 'Apply to Tabby Coyote' }),
    );
    await userEvent.click(
      within(dialog).getByRole('checkbox', { name: 'Apply to Whiskers Coyote' }),
    );
    const names = within(dialog).getAllByRole('textbox', { name: 'Name of the new colour' });
    expect(names).toHaveLength(2);
    await userEvent.clear(names[0] as HTMLElement);
    await userEvent.type(names[0] as HTMLElement, 'Desert');
    expect(
      within(dialog)
        .getAllByRole('textbox', { name: 'Name of the new colour' })
        .map((field) => (field as HTMLInputElement).value),
    ).toEqual(['Desert', 'Coyote']);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply selected (3)' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      newColours: [
        { key: 'coyote/desert', name: 'Desert', hex: '#81613c' },
        { key: 'coyote/coyote', name: 'Coyote', hex: '#81613c' },
      ],
    });
  });

  it('applies the ticked rows and keeps a refused one with its reason', async () => {
    const sent: unknown[] = [];
    renderAt(
      serve(manager, (body) => {
        sent.push(body);
        return {
          status: 200,
          body: {
            results: [
              { filamentId: '1', ok: true, colourId: BLACK, code: null, error: null },
              {
                filamentId: '3',
                ok: false,
                colourId: null,
                code: 'name_taken',
                error: 'Coyote is already a word of Khaki',
              },
            ],
            colours: COLOURS,
          },
        };
      }),
    );
    const dialog = await openDialog();
    await userEvent.click(
      await within(dialog).findByRole('checkbox', { name: 'Apply to Tabby Coyote' }),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply selected (2)' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      newEffects: [],
      newColours: [{ key: 'coyote/coyote', name: 'Coyote', hex: '#81613c' }],
      links: [
        { filamentId: '1', colourId: BLACK },
        { filamentId: '3', newColour: 'coyote/coyote' },
      ],
    });
    expect(await within(dialog).findByText('Coyote is already a word of Khaki')).toBeTruthy();
    expect(within(dialog).queryByRole('checkbox', { name: 'Apply to Whiskers Black' })).toBeNull();
  });

  it('says why the AI did not answer and asks it again on Try again', async () => {
    const failed = {
      ...BUILT_IN,
      ai: {
        state: 'failed',
        connection: 'Solar Mini (Kilo)',
        reason: 'rate_limited',
        serving: 'Solar Mini (Kilo)',
        unchecked: 0,
      },
    };
    const fetch = serve(manager, undefined, [failed, SUGGESTIONS]);
    renderAt(fetch);
    const dialog = await openDialog();
    const warning = await within(dialog).findByText(
      'AI did not answer (Solar Mini (Kilo): too many requests). Suggestions come from the built-in matcher only.',
    );
    expect(within(dialog).getByRole('checkbox', { name: 'Apply to Whiskers Black' })).toBeChecked();
    expect(
      within(
        within(dialog).getByRole('region', { name: 'No colour suggestion for 3 filaments' }),
      ).getByRole('checkbox', { name: 'Apply to Tabby Coyote' }),
    ).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(warning).not.toBeInTheDocument());
    const suggested = within(dialog).getByRole('list', { name: 'Suggested' });
    expect(
      await within(suggested).findByRole('checkbox', { name: 'Apply to Tabby Coyote' }),
    ).toBeInTheDocument();
    const asked = fetch.calls.filter(
      (call) =>
        call.path === '/api/filaments/colour-suggestions' && (call.body as { ai: boolean }).ai,
    );
    expect(asked).toHaveLength(2);
  });

  it('lists the filaments without a suggestion last, where a person may still pick a colour', async () => {
    renderAt(serve(manager));
    const dialog = await openDialog();
    const bare = await within(dialog).findByRole('region', {
      name: 'No colour suggestion for 1 filament',
    });
    await userEvent.click(within(bare).getByRole('button', { name: /Colour for Calico Dual/ }));
    await userEvent.click(await screen.findByRole('option', { name: 'Black' }));
    expect(within(bare).getByRole('checkbox', { name: 'Apply to Calico Dual' })).toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Apply selected (2)' })).toBeEnabled();
  });

  it('does not let people who cannot manage the catalog add colours', async () => {
    renderAt(serve(operator));
    const dialog = await openDialog();
    const coyote = await within(dialog).findByRole('checkbox', { name: 'Apply to Tabby Coyote' });
    expect(coyote).toBeDisabled();
    expect(within(dialog).queryByRole('textbox', { name: 'Name of the new colour' })).toBeNull();
  });
});

/** An effect as the farm suggests it: found by a word, or new from the AI. */
const byWord = (effectId: string, word: string) => ({
  suggestion: { effectId, newEffect: null },
  signals: [{ source: 'word', effectId, newEffect: null, word }],
  certain: true,
});
const byAi = (newEffect: string) => ({
  suggestion: { effectId: null, newEffect },
  signals: [{ source: 'ai', effectId: null, newEffect, word: null }],
  certain: false,
});

/** Suggestions with effects: 1 glow, 2 and 4 a new one, 5 matte without a colour, 3 has a colour. */
const [ROW_1, ROW_2, , ROW_4] = SUGGESTIONS.rows;
const WITH_EFFECTS = {
  ...SUGGESTIONS,
  rows: [
    { ...ROW_1, effect: byWord(GLOW, 'glow') },
    { ...ROW_2, effect: byAi('photochromic') },
    { ...ROW_4, effect: byAi('photochromic') },
  ],
  withoutSuggestion: [
    {
      filamentId: '5',
      allowedColourIds: [BLACK, KHAKI],
      effect: byWord(MATTE, 'matte'),
      ticked: true,
    },
  ],
  coloured: [{ filamentId: '3', effect: byWord(MATTE, 'matte'), ticked: true }],
  newEffects: [{ key: 'photochromic', name: 'Photochromic' }],
};
const WITH_KHAKI = [COLOURS[0], { ...COLOURS[1], filamentIds: ['3'] }];

describe('effects in the suggestions', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  function open(user: Me = manager, answer: unknown = WITH_EFFECTS) {
    const sent: unknown[] = [];
    const fetch = serve(
      user,
      (body) => {
        sent.push(body);
        return { status: 200, body: { results: [], colours: WITH_KHAKI, effects: EFFECTS } };
      },
      [answer],
      answer,
      WITH_KHAKI,
    );
    renderAt(fetch);
    return sent;
  }
  const effectOf = (dialog: HTMLElement, name: string) =>
    within(dialog).getByRole('button', { name: new RegExp(`Effect for ${name}`) });
  const apply = async (dialog: HTMLElement) =>
    userEvent.click(within(dialog).getByRole('button', { name: /^Apply selected/ }));

  it('show in the row with what found them, and are applied with the colour', async () => {
    const sent = open();
    const dialog = await openDialog();
    expect(await within(dialog).findByText('effect: word “glow”')).toBeVisible();
    expect(within(dialog).getByText('colour: word “Black” · hex')).toBeVisible();
    expect(effectOf(dialog, 'Whiskers Black')).toHaveTextContent('Glow');
    await apply(dialog);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      newColours: [],
      newEffects: [],
      links: [
        { filamentId: '1', colourId: BLACK, effectId: GLOW },
        { filamentId: '3', effectId: MATTE },
        { filamentId: '5', effectId: MATTE },
      ],
    });
  });

  it('a row where none was found opens the choice, and sends none until one is picked', async () => {
    const sent = open(manager, SUGGESTIONS);
    const dialog = await openDialog();
    await within(dialog).findByText('word “Black” · hex');
    await userEvent.click(effectOf(dialog, 'Whiskers Black'));
    expect(effectOf(dialog, 'Whiskers Black')).toHaveTextContent('Not marked');
    expect(effectOf(dialog, 'Whiskers Black')).toHaveFocus();
    await apply(dialog);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ links: [{ filamentId: '1', colourId: BLACK }] });
    expect(JSON.stringify(sent[0])).not.toContain('effectId');
  });

  it('a filament marked before shows its effect in place of the choice', async () => {
    const fetch = serve(manager, undefined, [SUGGESTIONS]);
    const marks: Record<string, object> = {
      '1': { effect: { id: GLOW, builtin: 'glow', name: null }, ordinary: false },
      '2': { effect: null, ordinary: true },
    };
    renderAt((async (input: Request) => {
      const reply = await fetch(input);
      if (!new URL(input.url).pathname.endsWith('/spoolman/filaments')) return reply;
      const body = await reply.json();
      body.filaments = body.filaments.map((one: { id: string }) => ({ ...one, ...marks[one.id] }));
      return new Response(JSON.stringify(body), { headers: reply.headers });
    }) as typeof globalThis.fetch);
    const dialog = await openDialog();
    const row = async (name: string) =>
      (await within(dialog).findByRole('checkbox', { name: `Apply to ${name}` })).closest('li');
    expect(await row('Whiskers Black')).toHaveTextContent('Glow');
    expect(await row('Laser Mouse Bottle')).toHaveTextContent('Ordinary');
    expect(within(dialog).queryByRole('button', { name: /Effect for Whiskers Black/ })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /Effect for Laser Mouse/ })).toBeNull();
    expect(effectOf(dialog, 'Tabby Coyote')).toBeVisible();
  });

  it('filaments with a colour keep it, and may be called ordinary', async () => {
    const sent = open();
    const dialog = await openDialog();
    const group = await within(dialog).findByRole('region', {
      name: 'The colour is set, an effect is possible: 1 filament',
    });
    expect(within(group).getByText('Khaki')).toBeVisible();
    expect(within(group).queryByRole('button', { name: /Colour for/ })).toBeNull();
    await userEvent.click(effectOf(group, 'Tabby Coyote'));
    await userEvent.click(await screen.findByRole('option', { name: 'Ordinary' }));
    await apply(dialog);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      links: expect.arrayContaining([{ filamentId: '3', effectId: null }]),
    });
  });

  it('a new one can be renamed in its row; rows with one name share one', async () => {
    const sent = open();
    const dialog = await openDialog();
    for (const name of ['Laser Mouse Bottle', 'Whiskers Coyote']) {
      await userEvent.click(
        await within(dialog).findByRole('checkbox', { name: `Apply to ${name}` }),
      );
    }
    await apply(dialog);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      newEffects: [{ key: 'photochromic', name: 'Photochromic' }],
    });
  });

  it('a renamed new one leaves the other row its name', async () => {
    const sent = open();
    const dialog = await openDialog();
    await within(dialog).findByText('effect: word “glow”');
    const names = () => within(dialog).getAllByRole('textbox', { name: 'Name of the new effect' });
    await userEvent.clear(names()[0] as HTMLElement);
    await userEvent.type(names()[0] as HTMLElement, 'Sun');
    expect(names().map((field) => (field as HTMLInputElement).value)).toEqual([
      'Sun',
      'Photochromic',
    ]);
    for (const name of ['Laser Mouse Bottle', 'Whiskers Coyote']) {
      await userEvent.click(within(dialog).getByRole('checkbox', { name: `Apply to ${name}` }));
    }
    await apply(dialog);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      newEffects: [
        { key: 'sun', name: 'Sun' },
        { key: 'photochromic', name: 'Photochromic' },
      ],
    });
  });

  it('new ones the AI named apart become one when a person gives them one name', async () => {
    const answer = {
      ...WITH_EFFECTS,
      rows: [
        { ...ROW_2, effect: byAi('photochromic') },
        { ...ROW_4, effect: byAi('uv change') },
      ],
      newEffects: [
        { key: 'photochromic', name: 'Photochromic' },
        { key: 'uv change', name: 'UV change' },
      ],
    };
    const sent = open(manager, answer);
    const dialog = await openDialog();
    const names = await within(dialog).findAllByRole('textbox', { name: 'Name of the new effect' });
    await userEvent.clear(names[1] as HTMLElement);
    await userEvent.type(names[1] as HTMLElement, 'photochromic');
    for (const name of ['Laser Mouse Bottle', 'Whiskers Coyote']) {
      await userEvent.click(within(dialog).getByRole('checkbox', { name: `Apply to ${name}` }));
    }
    await apply(dialog);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      newEffects: [{ key: 'photochromic', name: 'Photochromic' }],
      links: expect.arrayContaining([
        expect.objectContaining({ filamentId: '2', newEffect: 'photochromic' }),
        expect.objectContaining({ filamentId: '4', newEffect: 'photochromic' }),
      ]),
    });
  });

  it('a new one is not chosen for people who cannot add it, and does not hold the colour', async () => {
    const sent = open(operator);
    const dialog = await openDialog();
    const box = await within(dialog).findByRole('checkbox', {
      name: 'Apply to Laser Mouse Bottle',
    });
    expect(effectOf(dialog, 'Laser Mouse Bottle')).toHaveTextContent('Not marked');
    await userEvent.click(box);
    await apply(dialog);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      newEffects: [],
      links: expect.arrayContaining([{ filamentId: '2', colourId: KHAKI }]),
    });
  });

  it('stay as a person chose when the AI answers later', () => {
    const first = mergeChoices(new Map(), WITH_EFFECTS as never, true);
    expect(first.get('1')).toMatchObject({ effect: GLOW, ticked: true });
    expect(first.get('2')).toMatchObject({ effect: 'new:photochromic' });
    expect(first.get('3')).toMatchObject({ choice: 'none', effect: MATTE, ticked: true });
    const chosen = new Map([
      ['1', { choice: BLACK, effect: 'ordinary', ticked: true, touched: true }],
      ['5', { choice: 'none', effect: null, ticked: false, touched: false }],
    ]);
    const next = mergeChoices(chosen, WITH_EFFECTS as never, true);
    expect(next.get('1')?.effect).toBe('ordinary');
    expect(next.get('5')).toMatchObject({ effect: MATTE, ticked: true });
  });

  it('are offered from the Effects section too, and the dialog says when there is nothing', async () => {
    const nothing = { ...SUGGESTIONS, rows: [], newColours: [], withoutSuggestion: [] };
    renderAt(serve(manager, undefined, [nothing], nothing), '/filaments?section=effects');
    const dialog = await openDialog();
    expect(await within(dialog).findByText(/^Nothing to suggest/)).toBeVisible();
  });

  it.each([
    ['is not connected', { state: 'not_used', connection: null, reason: null }],
    ['fails', { state: 'failed', connection: 'Solar Mini (Kilo)', reason: 'timeout' }],
  ])('shows the built-in suggestions that come after the AI part %s', async (_case, state) => {
    const first = { ...BUILT_IN, ai: { ...BUILT_IN.ai, ...state } };
    const fetch = serve(manager, undefined, [first]);
    let release = () => {};
    const late = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt((async (input: Request) => {
      const isBuiltIn =
        input.url.endsWith('/colour-suggestions') && !(await input.clone().json()).ai;
      if (isBuiltIn) await late;
      return fetch(input);
    }) as typeof globalThis.fetch);
    const dialog = await openDialog();
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path.endsWith('/colour-suggestions'))).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    expect(
      await within(dialog).findByRole('checkbox', { name: 'Apply to Whiskers Black' }),
    ).toBeChecked();
  });

  it('says how many filaments the AI did not check', async () => {
    open(manager, { ...WITH_EFFECTS, ai: { ...SUGGESTIONS.ai, unchecked: 40 } });
    const dialog = await openDialog();
    expect(
      await within(dialog).findByText('The AI did not check 40 filaments for effects.'),
    ).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});

describe('applying again in an open dialog', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  const failure = (filamentId: string, colourId: string | null, error: string) => ({
    filamentId,
    ok: false,
    colourId,
    code: 'name_taken',
    error,
  });
  const applyButton = (dialog: HTMLElement) =>
    within(dialog).getByRole('button', { name: /^Apply selected/ });

  it('a row that got its new colour but not its effect sends only the effect', async () => {
    const coyote = { ...COLOURS[1], id: COYOTE, name: 'Coyote', filamentIds: ['3'] };
    const answer = {
      ...SUGGESTIONS,
      rows: [{ ...SUGGESTIONS.rows[2], effect: byAi('photochromic') }],
      newEffects: [{ key: 'photochromic', name: 'Photochromic' }],
    };
    const sent: unknown[] = [];
    const links = (body: unknown) => {
      sent.push(body);
      const results = [failure('3', COYOTE, 'Photochromic is already a word of Glow')];
      return {
        status: 200,
        body: { results, colours: [...COLOURS, coyote], effects: EFFECTS },
      };
    };
    // The list of colours is asked for once: the answer to the links brings the new one.
    renderAt(serve(manager, links, [answer], answer));
    const dialog = await openDialog();
    await userEvent.click(
      await within(dialog).findByRole('checkbox', { name: 'Apply to Tabby Coyote' }),
    );
    await userEvent.click(applyButton(dialog));
    await within(dialog).findByText('Photochromic is already a word of Glow');
    expect(within(dialog).getByText('Coyote')).toBeVisible();
    const name = within(dialog).getByRole('textbox', { name: 'Name of the new effect' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Sun');
    await userEvent.click(applyButton(dialog));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({
      newColours: [],
      newEffects: [{ key: 'sun', name: 'Sun' }],
      links: [{ filamentId: '3', newEffect: 'sun' }],
    });
  });

  it('an AI answer that comes after an apply does not undo what was applied', async () => {
    const sent: unknown[] = [];
    const links = (body: unknown) => {
      sent.push(body);
      const results = [
        { filamentId: '1', ok: true, colourId: KHAKI, code: null, error: null },
        failure('2', null, 'The bottle rolled away'),
      ];
      const colours = [COLOURS[0], { ...COLOURS[1], filamentIds: ['1'] }];
      return { status: 200, body: { results, colours, effects: EFFECTS } };
    };
    const fetch = serve(manager, links);
    let release = () => {};
    const late = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt((async (input: Request) => {
      if (input.url.endsWith('/colour-suggestions') && (await input.clone().json()).ai) await late;
      return fetch(input);
    }) as typeof globalThis.fetch);
    const dialog = await openDialog();
    await userEvent.click(
      await within(dialog).findByRole('button', { name: /Colour for Whiskers Black/ }),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'Khaki' }));
    await userEvent.click(
      within(dialog).getByRole('checkbox', { name: 'Apply to Laser Mouse Bottle' }),
    );
    await userEvent.click(applyButton(dialog));
    await within(dialog).findByText('The bottle rolled away');
    release();
    await within(dialog).findByRole('checkbox', { name: 'Apply to Tabby Coyote' });
    expect(within(dialog).queryByRole('checkbox', { name: 'Apply to Whiskers Black' })).toBeNull();
    await userEvent.click(applyButton(dialog));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ links: [{ filamentId: '2', colourId: KHAKI }] });
  });

  it('can be asked for from the last list while Spoolman does not answer', async () => {
    const fetch = serve(manager);
    renderAt((async (input: Request) => {
      const reply = await fetch(input);
      if (!new URL(input.url).pathname.endsWith('/spoolman/filaments')) return reply;
      const body = { ...(await reply.json()), spoolman: 'unavailable' };
      return new Response(JSON.stringify(body), { headers: reply.headers });
    }) as typeof globalThis.fetch);
    const dialog = await openDialog();
    expect(
      await within(dialog).findByRole('checkbox', { name: 'Apply to Whiskers Black' }),
    ).toBeChecked();
  });
});

describe('merging an answer into the choices', () => {
  it('keeps what a person touched and takes the rest from the new answer', () => {
    const touched = new Map([
      ['1', { choice: KHAKI, effect: null, ticked: true, touched: true }],
      ['2', { choice: BLACK, effect: null, ticked: true, touched: false }],
    ]);
    const next = mergeChoices(touched, SUGGESTIONS as never, true);
    expect(next.get('1')).toEqual({ choice: KHAKI, effect: null, ticked: true, touched: true });
    expect(next.get('2')).toEqual({ choice: KHAKI, effect: null, ticked: false, touched: false });
    expect(next.get('3')).toEqual({
      choice: 'new:coyote',
      effect: null,
      ticked: false,
      touched: false,
    });
  });
});
