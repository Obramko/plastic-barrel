import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { AiConnections } from './AiConnections.tsx';

const PRESETS = [
  {
    id: 'kilo',
    label: 'Kilo, no key',
    kind: 'openai',
    baseUrl: 'https://kilo.example/v1',
    keyUrl: null,
    needsKey: false,
    editableAddress: false,
    trainingWarning: true,
    checkedModels: ['tabby/whisker-mini'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    kind: 'anthropic',
    baseUrl: 'https://anthropic.example',
    keyUrl: 'https://anthropic.example/keys',
    needsKey: true,
    editableAddress: false,
    trainingWarning: false,
    checkedModels: [],
  },
  {
    id: 'ollama',
    label: 'Ollama',
    kind: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    keyUrl: null,
    needsKey: false,
    editableAddress: true,
    trainingWarning: false,
    checkedModels: [],
  },
];

/** A free model at the keyless preset, checked once. */
const WHISKER: Connection = {
  id: 'c-whisker',
  name: 'Whisker mini',
  preset: 'kilo',
  baseUrl: 'https://kilo.example/v1',
  model: 'tabby/whisker-mini',
  acceptsImages: false,
  hasKey: false,
  checkedAt: '2026-10-25T10:00:00.000Z',
  createdAt: '2026-10-25T09:00:00.000Z',
};

type Connection = {
  id: string;
  name: string;
  preset: string;
  baseUrl: string;
  model: string;
  acceptsImages: boolean;
  hasKey: boolean;
  checkedAt: string | null;
  createdAt: string;
};

function open(start: { connections?: Connection[]; usedBy?: string | null } = {}) {
  let connections = start.connections ?? [WHISKER];
  let usedBy = start.usedBy ?? null;
  const fetch = fakeFetch((method, path, body) => {
    if (path === '/api/settings/ai-presets') return { status: 200, body: PRESETS };
    if (path === '/api/settings/ai-connections' && method === 'GET') {
      return { status: 200, body: connections };
    }
    if (path === '/api/settings/ai-uses' && method === 'GET') {
      return {
        status: 200,
        body: [{ use: 'colour_suggestions', needs: ['text'], connectionId: usedBy }],
      };
    }
    if (path === '/api/settings/ai-uses/colour_suggestions' && method === 'PUT') {
      usedBy = (body as { connectionId: string | null }).connectionId;
      return { status: 204 };
    }
    if (path === '/api/settings/ai-connections' && method === 'POST') {
      const input = body as Partial<Connection>;
      const added = { ...WHISKER, ...input, id: 'c-new', checkedAt: null };
      connections = [...connections, added];
      return { status: 201, body: added };
    }
    if (path === `/api/settings/ai-connections/${WHISKER.id}` && method === 'DELETE') {
      connections = connections.filter((connection) => connection.id !== WHISKER.id);
      usedBy = null;
      return { status: 204 };
    }
    if (path === '/api/settings/ai-connections/c-whisker/check') {
      return {
        status: 200,
        body: { ok: false, ms: null, reason: 'rate_limited', message: 'Slow down, kitten.' },
      };
    }
    if (path === '/api/settings/ai-connections/c-new/check') {
      return { status: 200, body: { ok: true, ms: 1200, reason: null, message: null } };
    }
    return { status: 404 };
  });
  renderInApp(<AiConnections />, { fetch, clock: new FakeClock(TEST_NOW) });
  return { fetch };
}

describe('AI connections', () => {
  it('offers a tile for every preset; the keyless one asks for no key', async () => {
    const user = userEvent.setup();
    open({ connections: [] });
    expect(
      await screen.findByText(
        'No AI connections. Colour suggestions use the built-in matcher only.',
      ),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an AI connection' });
    const tiles = within(dialog).getAllByRole('radio');
    expect(tiles.map((tile) => tile.closest('label')?.textContent)).toEqual([
      'Kilo, no keyNo key needed',
      'Anthropic',
      'OllamaNo key needed',
    ]);
    expect(within(dialog).queryByLabelText(/^Key/)).toBeNull();
    expect(within(dialog).getByText(/may use requests for training/)).toBeVisible();

    await user.click(within(dialog).getByRole('radio', { name: 'Anthropic' }));
    expect(within(dialog).getByLabelText(/^Key/)).toBeRequired();
    expect(within(dialog).getByRole('link', { name: 'Where to get a key' })).toHaveAttribute(
      'href',
      'https://anthropic.example/keys',
    );
  });

  it('adds a connection, then checks it: "Works, 1.2 s"', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ connections: [] });
    await user.click(await screen.findByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an AI connection' });
    await user.type(within(dialog).getByRole('combobox', { name: /Model/ }), 'tabby/whisker-mini');
    await user.keyboard('{Tab}');
    await user.click(within(dialog).getByRole('button', { name: 'Add and check' }));
    expect(await screen.findByText('Works, 1.2 s')).toBeVisible();
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/settings/ai-connections',
      body: {
        name: 'tabby/whisker-mini (Kilo, no key)',
        preset: 'kilo',
        model: 'tabby/whisker-mini',
        acceptsImages: false,
      },
    });
  });

  it('shows why a check failed', async () => {
    const user = userEvent.setup();
    open();
    const card = await screen.findByRole('article', { name: 'Whisker mini' });
    await user.click(within(card).getByRole('button', { name: 'Check' }));
    expect(await within(card).findByText('too many requests Slow down, kitten.')).toBeVisible();
  });

  it('names what a use sends, and the training warning, before Turn on', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: /Not used/ }));
    await user.click(await screen.findByRole('option', { name: 'Whisker mini' }));
    const ask = await screen.findByRole('dialog', {
      name: 'Use Whisker mini for Colour suggestions',
    });
    expect(ask).toHaveTextContent('Sent to Kilo, no key each time someone presses');
    expect(ask).toHaveTextContent('Filament comments, spools, orders and people are not sent.');
    expect(within(ask).getByText(/may use requests for training/)).toBeVisible();
    expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
    await user.click(within(ask).getByRole('button', { name: 'Turn on' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/ai-uses/colour_suggestions',
        body: { connectionId: WHISKER.id },
      }),
    );
  });

  it('names the uses that lose their connection when it is removed', async () => {
    const user = userEvent.setup();
    open({ usedBy: WHISKER.id });
    const card = await screen.findByRole('article', { name: 'Whisker mini' });
    await user.click(within(card).getByRole('button', { name: 'Remove' }));
    const ask = await screen.findByRole('dialog', { name: 'Remove Whisker mini' });
    expect(ask).toHaveTextContent('Colour suggestions will not use AI any more.');
    await user.click(within(ask).getByRole('button', { name: 'Remove' }));
    expect(
      await screen.findByText(
        'No AI connections. Colour suggestions use the built-in matcher only.',
      ),
    ).toBeVisible();
  });
});
