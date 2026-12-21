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
    },
    {
      filamentId: '2',
      suggestion: { colourId: KHAKI, newColour: null },
      signals: [signal('hex', KHAKI)],
      ticked: false,
      allowedColourIds: [BLACK, KHAKI],
    },
    {
      filamentId: '3',
      suggestion: { colourId: null, newColour: 'coyote' },
      signals: [signal('ai', null, { newColour: 'coyote' })],
      ticked: false,
      allowedColourIds: [BLACK, KHAKI],
    },
    {
      filamentId: '4',
      suggestion: { colourId: null, newColour: 'coyote' },
      signals: [signal('ai', null, { newColour: 'coyote' })],
      ticked: false,
      allowedColourIds: [BLACK, KHAKI],
    },
  ],
  newColours: [{ key: 'coyote', name: 'Coyote', hex: '#81613c', filamentIds: ['3', '4'] }],
  withoutSuggestion: [{ filamentId: '5', allowedColourIds: [BLACK, KHAKI] }],
  ai: {
    state: 'answered',
    connection: 'Solar Mini (Kilo)',
    reason: null,
    serving: 'Solar Mini (Kilo)',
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
  })),
  ai: { state: 'not_used', connection: null, reason: null, serving: 'Solar Mini (Kilo)' },
};

function serve(
  user: Me,
  links?: (body: unknown) => { status: number; body?: unknown },
  aiAnswers: unknown[] = [SUGGESTIONS],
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
    if (path === '/api/named-colours') return { status: 200, body: COLOURS };
    if (path === '/api/spoolman/filaments') {
      const all = query.get('colour') === 'none' ? FILAMENTS : FILAMENTS;
      return { status: 200, body: { spoolman: 'available', total: all.length, filaments: all } };
    }
    if (path === '/api/filaments/colour-suggestions' && method === 'POST') {
      if ((body as { ai: boolean }).ai) {
        return { status: 200, body: aiAnswers.length > 1 ? aiAnswers.shift() : aiAnswers[0] };
      }
      return { status: 200, body: BUILT_IN };
    }
    if (path === '/api/filaments/colour-links' && method === 'POST' && links !== undefined) {
      return links(body);
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(fetch: typeof globalThis.fetch) {
  render(
    <App
      fetch={fetch}
      clock={clock}
      history={createMemoryHistory({ initialEntries: ['/filaments'] })}
    />,
  );
}

async function openDialog() {
  await userEvent.click(await screen.findByRole('button', { name: 'Suggest colours' }));
  return screen.findByRole('dialog', { name: 'Suggested colours' });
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
    const bare = within(dialog).getByRole('region', { name: 'No suggestion for 1 filament' });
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
        within(dialog).getByRole('region', { name: 'No suggestion for 3 filaments' }),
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
      name: 'No suggestion for 1 filament',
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

describe('merging an answer into the choices', () => {
  it('keeps what a person touched and takes the rest from the new answer', () => {
    const touched = new Map([
      ['1', { choice: KHAKI, ticked: true, touched: true }],
      ['2', { choice: BLACK, ticked: true, touched: false }],
    ]);
    const next = mergeChoices(touched, SUGGESTIONS as never);
    expect(next.get('1')).toEqual({ choice: KHAKI, ticked: true, touched: true });
    expect(next.get('2')).toEqual({ choice: KHAKI, ticked: false, touched: false });
    expect(next.get('3')).toEqual({ choice: 'new:coyote', ticked: false, touched: false });
  });
});
