import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { AiConnections } from './AiConnections.tsx';

const PRESETS = [
  {
    id: 'kilo',
    label: 'Kilo',
    kind: 'openai',
    baseUrl: 'https://kilo.example/v1',
    keyUrl: null,
    needsKey: false,
    editableAddress: false,
    trainingWarning: true,
    checkedModels: ['tabby/whisker-mini'],
    commandModels: { simple: ['tabby/whisker-mini'], smart: [] },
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
    commandModels: { simple: [], smart: [] },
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
    commandModels: { simple: [], smart: [] },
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
  keyValidUntil?: string | null;
  keyRejectedAt?: string | null;
};

type PartUse = { connectionId: string | null; sends: string[] };
const PART_EXTRAS = ['file_name', 'product_names', 'confirmed_objects'];

/** A model at a provider that takes a key. */
const HAIKU: Connection = {
  id: 'c-haiku',
  name: 'Haiku cat',
  preset: 'anthropic',
  baseUrl: 'https://anthropic.example',
  model: 'haiku-cat',
  acceptsImages: false,
  hasKey: true,
  checkedAt: '2026-10-25T10:00:00.000Z',
  createdAt: '2026-10-25T09:00:00.000Z',
  keyValidUntil: null,
  keyRejectedAt: null,
};

function open(
  start: {
    connections?: Connection[];
    usedBy?: string | null;
    use?: string;
    parts?: PartUse | null;
    farm?: Partial<typeof DEFAULT_SETTINGS>;
    checkTools?: { ok: boolean; reason: string | null; message: string | null };
  } = {},
) {
  const use = start.use ?? 'colour_suggestions';
  let connections = start.connections ?? [WHISKER];
  let usedBy = start.usedBy ?? null;
  let parts = start.parts ?? null;
  let farm = { ...DEFAULT_SETTINGS, ...start.farm };
  const fetch = fakeFetch((method, path, body) => {
    if (path === '/api/settings' || path === '/api/settings/farm') {
      if (method === 'PUT') farm = { ...farm, ...(body as object) };
      return {
        status: 200,
        body: { farm, mine: {}, effective: { language: 'en', timeZone: 'UTC' } },
      };
    }
    if (path.endsWith('/check-tools')) {
      const check = start.checkTools ?? { ok: true, reason: null, message: null };
      return { status: 200, body: { ms: check.ok ? 900 : null, ...check } };
    }
    if (path === '/api/settings/ai-presets') return { status: 200, body: PRESETS };
    if (path === '/api/settings/ai-connections' && method === 'GET') {
      return { status: 200, body: connections };
    }
    if (path === '/api/settings/ai-uses' && method === 'GET') {
      return {
        status: 200,
        body: [
          {
            use,
            needs: ['text'],
            connectionId: usedBy,
            extras: [],
            sends: [],
          },
          ...(parts === null
            ? []
            : [{ use: 'part_suggestions', needs: ['text'], extras: PART_EXTRAS, ...parts }]),
        ],
      };
    }
    if (path === '/api/settings/ai-uses/part_suggestions' && method === 'PUT') {
      parts = { sends: [], ...(body as { connectionId: string | null }) };
      return { status: 204 };
    }
    if (path === `/api/settings/ai-uses/${use}` && method === 'PUT') {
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
    if (path === `/api/settings/ai-connections/${HAIKU.id}` && method === 'PATCH') {
      const change = body as { keyValidUntil?: string | null; name?: string };
      if (change.name === 'Taken cat') {
        return {
          status: 409,
          body: { error: 'Taken', code: 'ai_connection_name_taken' },
        };
      }
      if (change.name !== undefined) {
        const renamed = { ...HAIKU, name: change.name };
        connections = connections.map((c) => (c.id === HAIKU.id ? renamed : c));
        return { status: 200, body: renamed };
      }
      connections = connections.map((connection) =>
        connection.id === HAIKU.id
          ? { ...connection, keyValidUntil: change.keyValidUntil ?? null, keyRejectedAt: null }
          : connection,
      );
      return { status: 200, body: connections.find((connection) => connection.id === HAIKU.id) };
    }
    if (path === `/api/settings/ai-connections/${HAIKU.id}/check`) {
      return { status: 200, body: { ok: true, ms: 800, reason: null, message: null } };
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
        'No AI connections. The farm makes its suggestions by itself, and nobody can ask questions.',
      ),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an AI connection' });
    const tiles = within(dialog).getAllByRole('radio');
    expect(tiles.map((tile) => tile.closest('label')?.textContent)).toEqual([
      'KiloNo key needed',
      'Anthropic',
      'OllamaNo key needed',
    ]);
    expect(within(dialog).queryByLabelText(/^Key(?! valid)/)).toBeNull();
    expect(within(dialog).getByText(/may use requests for training/)).toBeVisible();

    await user.click(within(dialog).getByRole('radio', { name: 'Anthropic' }));
    expect(within(dialog).getByLabelText(/^Key(?! valid)/)).toBeRequired();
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
        name: 'tabby/whisker-mini (Kilo)',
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
    expect(ask).toHaveTextContent('Sent to Kilo each time someone presses');
    expect(ask).toHaveTextContent('the farm’s effects and their other names');
    expect(ask).toHaveTextContent('each filament without a colour name or an effect mark');
    expect(ask).toHaveTextContent('Filament comments, spools, orders and people are not sent.');
    expect(within(ask).getByText(/may use requests for training/)).toBeVisible();
    expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
    await user.click(within(ask).getByRole('button', { name: 'Turn on' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/ai-uses/colour_suggestions',
        body: { connectionId: WHISKER.id, sends: [] },
      }),
    );
  });

  it('lets the farm choose what part suggestions send, before Turn on and later', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ usedBy: WHISKER.id, parts: { connectionId: null, sends: [] } });
    const puts = () => fetch.calls.filter((call) => call.method === 'PUT').map((call) => call.body);
    await user.click(await screen.findByRole('button', { name: /Not used/ }));
    await user.click(await screen.findByRole('option', { name: 'Whisker mini' }));
    const ask = await screen.findByRole('dialog', {
      name: 'Use Whisker mini for Part suggestions',
    });
    expect(ask).toHaveTextContent('the names of the farm’s parts');
    const box = (within_: HTMLElement, name: RegExp) =>
      within(within_).getByRole('checkbox', { name });
    for (const name of [/name of the file/, /products/, /already linked/]) {
      expect(box(ask, name)).toBeChecked();
    }
    await user.click(box(ask, /products/));
    await user.click(within(ask).getByRole('button', { name: 'Turn on' }));
    await waitFor(() =>
      expect(puts()).toEqual([
        { connectionId: WHISKER.id, sends: ['file_name', 'confirmed_objects'] },
      ]),
    );

    await user.click(await screen.findByRole('button', { name: 'What is sent' }));
    const again = await screen.findByRole('dialog', { name: 'What Part suggestions send' });
    expect(box(again, /products/)).not.toBeChecked();
    expect(box(again, /name of the file/)).toBeChecked();
    await user.click(box(again, /name of the file/));
    await user.click(within(again).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(puts().at(-1)).toEqual({ connectionId: WHISKER.id, sends: ['confirmed_objects'] }),
    );
  });

  it.each([
    [
      'farm_questions',
      'Farm questions',
      [
        'Sent to Kilo each time someone asks a question in the app or the bot:',
        'the question and up to three earlier ones with their answers;',
        'the prints of the last 7 days, with their names and file names;',
        'logins of the people in it, such as who started a print or set a clearing hold; for questions about people also when they are at the farm;',
        'notes on clearing holds, print blocks and repairs, and error messages of printers, as they are written;',
        'for a question asked at a printer or a print: Klipper’s message, the farm’s explanation of the stop with the printers that stopped at the same time, and the printer’s recent log entries in the farm;',
        'for a question asked at a print also: its plate, how it went and ended, the filament loaded, its rejected parts and spool changes;',
        'the slicer and its version, the profiles and the settings that shape it: nozzle, layers, walls, temperatures, speeds, flow, retraction, infill, fan, supports and brim.',
        'Customers, email addresses, passwords, keys and comments of spools are not sent.',
        'Pictures and the end of the printer’s own log are sent only if you allow them below.',
        'Names of orders are sent as you wrote them.',
      ],
    ],
    [
      'docs_questions',
      'Documentation questions',
      [
        'Sent to Kilo each time someone asks how to use the manager:',
        'up to three earlier ones with their answers while farm questions are off;',
        'pages of the documentation.',
        'Nothing else about the farm is sent, only what the person wrote in the question.',
      ],
    ],
  ])('names what %s send before Turn on', async (use, label, lines) => {
    const user = userEvent.setup();
    const { fetch } = open({ use });
    await user.click(await screen.findByRole('button', { name: /Not used/ }));
    await user.click(await screen.findByRole('option', { name: 'Whisker mini' }));
    const ask = await screen.findByRole('dialog', { name: `Use Whisker mini for ${label}` });
    for (const line of lines) expect(ask).toHaveTextContent(line);
    await user.click(within(ask).getByRole('button', { name: 'Turn on' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/settings/ai-uses/${use}`,
        body: { connectionId: WHISKER.id, sends: [] },
      }),
    );
  });

  it('sends the log and photos only once each is allowed, and only with farm questions on', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ use: 'farm_questions', usedBy: WHISKER.id });
    const log = await screen.findByRole('checkbox', { name: 'Also send the printer’s log' });
    const photos = screen.getByRole('checkbox', { name: 'Allow photos in questions' });
    expect(log).not.toBeChecked();
    expect(photos).not.toBeChecked();
    expect(log).toHaveAccessibleDescription(/up to 80 lines .* text a macro wrote may remain\.$/);
    expect(photos).toHaveAccessibleDescription(/does not take images, so none can be sent\.$/);
    await user.click(log);
    await waitFor(() => expect(log).toBeChecked());
    expect(photos).not.toBeChecked();
    const saved = fetch.calls.filter(({ method }) => method === 'PUT');
    expect(saved.map(({ body }) => body)).toEqual([{ questionsSendLog: 'on' }]);
  });

  it('offers neither while farm questions are off', async () => {
    open({ use: 'farm_questions' });
    await screen.findByRole('button', { name: /Not used/ });
    expect(screen.queryByRole('checkbox', { name: /printer’s log/ })).not.toBeInTheDocument();
  });

  it('says what commands send, before Turn on', async () => {
    const user = userEvent.setup();
    open({ use: 'commands' });
    expect(await screen.findByText(/Nobody can give the farm commands in the bot/)).toBeVisible();
    expect(screen.queryByRole('radio', { name: /^Smart/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Commands in the bot/ }));
    await user.click(await screen.findByRole('option', { name: 'Whisker mini' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('a text forwarded with it');
    expect(dialog).toHaveTextContent('in the Smart mode');
    expect(dialog).toHaveTextContent('Customers');
  });

  it('turns on Smart only after the model called a tool', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ use: 'commands', usedBy: WHISKER.id });
    const simple = await screen.findByRole('radio', { name: /^Simple/ });
    const smart = screen.getByRole('radio', { name: /^Smart/ });
    expect(simple).toBeChecked();
    expect(simple).toHaveAccessibleName(/Cheap\. .*“pause Tiger”.*Claude Haiku 5\.5/);
    expect(smart).toHaveAccessibleName(/Much more expensive.*Claude Opus 5\.6/);
    expect(screen.queryByText(/Nobody has checked/)).not.toBeInTheDocument();
    await user.click(smart);
    await waitFor(() => expect(smart).toBeChecked());
    const sent = fetch.calls.filter(({ method }) => method !== 'GET');
    expect(sent.map(({ path, body }) => [path, body])).toEqual([
      [`/api/settings/ai-connections/${WHISKER.id}/check-tools`, undefined],
      ['/api/settings/farm', { commandsMode: 'smart' }],
    ]);
    expect(await screen.findByText(/Nobody has checked tabby\/whisker-mini/)).toBeVisible();
  });

  it('stays on Simple when the model cannot call tools, and says why', async () => {
    const user = userEvent.setup();
    const { fetch } = open({
      use: 'commands',
      usedBy: WHISKER.id,
      checkTools: { ok: false, reason: 'refused', message: 'No tools here.' },
    });
    await user.click(await screen.findByRole('radio', { name: /^Smart/ }));
    expect(await screen.findByText(/stay on Simple/)).toHaveTextContent(
      'tabby/whisker-mini did not pass the check for the Smart mode, so commands stay on Simple: the provider refused the request. No tools here.',
    );
    expect(screen.getByRole('radio', { name: /^Simple/ })).toBeChecked();
    expect(fetch.calls.some(({ path }) => path === '/api/settings/farm')).toBe(false);
  });

  it('says in plain words that a model only talks', async () => {
    const user = userEvent.setup();
    open({
      use: 'commands',
      usedBy: WHISKER.id,
      checkTools: { ok: false, reason: 'bad_answer', message: 'The AI did not call the tool.' },
    });
    await user.click(await screen.findByRole('radio', { name: /^Smart/ }));
    expect(await screen.findByText(/stay on Simple/)).toHaveTextContent(
      /stay on Simple: it answers, but does not call tools\.$/,
    );
  });

  it('goes back to Simple without asking the model', async () => {
    const user = userEvent.setup();
    const { fetch } = open({
      use: 'commands',
      usedBy: WHISKER.id,
      farm: { commandsMode: 'smart' },
    });
    await user.click(await screen.findByRole('radio', { name: /^Simple/ }));
    await waitFor(() => expect(screen.getByRole('radio', { name: /^Simple/ })).toBeChecked());
    expect(fetch.calls.filter(({ method }) => method !== 'GET')).toMatchObject([
      { path: '/api/settings/farm', body: { commandsMode: 'simple' } },
    ]);
  });

  it('saves how many smart commands the farm may give', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    const field = await screen.findByRole('textbox', {
      name: 'Smart commands the whole farm may give in 24 hours',
    });
    expect(field).toHaveValue('50');
    await user.clear(field);
    await user.type(field, '10{Tab}');
    await user.click(screen.getByRole('button', { name: 'Save the limits' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { smartCommandsPerFarmDay: 10 },
      }),
    );
  });

  it('saves the question limits, never below one', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    const person = await screen.findByRole('textbox', {
      name: 'Questions a person may ask in an hour',
    });
    expect(person).toHaveValue('20');
    expect(
      screen.getByRole('textbox', { name: 'Questions the whole farm may ask in 24 hours' }),
    ).toHaveValue('200');
    await user.clear(person);
    await user.type(person, '0{Tab}');
    expect(person).toHaveValue('1');
    await user.click(screen.getByRole('button', { name: 'Save the limits' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { questionsPerPersonHour: 1 },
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
        'No AI connections. The farm makes its suggestions by itself, and nobody can ask questions.',
      ),
    ).toBeVisible();
  });

  it.each([
    ['2027-03-21', null, 'Key valid until Mar 21, 2027', 'text-muted'],
    ['2026-11-21', null, 'Key expires in 26 days', 'text-check'],
    ['2026-10-27', null, 'Key expires tomorrow', 'text-check'],
    ['2026-10-26', null, 'Key expires today', 'text-check'],
    ['2026-10-01', null, 'Key expired on Oct 1, 2026', 'text-check'],
    ['2026-11-21', '2026-10-20T08:00:00.000Z', 'Key does not work since Oct 20', 'text-err'],
  ])('a key valid until %s, rejected since %s, reads "%s"', async (until, rejected, text, tone) => {
    open({ connections: [{ ...HAIKU, keyValidUntil: until, keyRejectedAt: rejected }] });
    const card = await screen.findByRole('article', { name: 'Haiku cat' });
    const line = await within(card).findByText(text);
    expect(line.closest(`.${tone}`)).not.toBeNull();
  });

  it('says nothing of a key without a date', async () => {
    open({ connections: [HAIKU] });
    const card = await screen.findByRole('article', { name: 'Haiku cat' });
    expect(within(card).queryByText(/Key /)).toBeNull();
  });

  it('replaces the key with its date, keeps the connection, then checks it', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ connections: [HAIKU] });
    const card = await screen.findByRole('article', { name: 'Haiku cat' });
    await user.click(within(card).getByRole('button', { name: 'Replace key' }));
    const dialog = await screen.findByRole('dialog', { name: 'Replace key: Haiku cat' });
    await user.type(within(dialog).getByLabelText(/^Key(?! valid)/), 'sk-new-catnip');
    fireEvent.change(within(dialog).getByLabelText(/Key valid until/), {
      target: { value: '2027-06-01' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Replace and check' }));
    expect(await within(card).findByText('Works, 0.8 s')).toBeVisible();
    expect(fetch.calls).toContainEqual({
      method: 'PATCH',
      path: `/api/settings/ai-connections/${HAIKU.id}`,
      body: { key: 'sk-new-catnip', keyValidUntil: '2027-06-01' },
    });
    expect(await within(card).findByText('Key valid until Jun 1, 2027')).toBeVisible();
  });

  it('renames a connection, and says when another one has the name', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ connections: [HAIKU] });
    const card = await screen.findByRole('article', { name: 'Haiku cat' });
    await user.click(within(card).getByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename the connection' });
    const name = within(dialog).getByRole('textbox', { name: /Name/ });
    expect(name).toHaveValue('Haiku cat');
    await user.clear(name);
    await user.type(name, 'Taken cat');
    await user.click(within(dialog).getByRole('button', { name: 'Rename' }));
    expect(
      await within(dialog).findByText('Another AI connection already has this name.'),
    ).toBeVisible();
    await user.clear(name);
    await user.type(name, 'Poet cat');
    await user.click(within(dialog).getByRole('button', { name: 'Rename' }));
    expect(await screen.findByRole('article', { name: 'Poet cat' })).toBeVisible();
    expect(fetch.calls).toContainEqual({
      method: 'PATCH',
      path: `/api/settings/ai-connections/${HAIKU.id}`,
      body: { name: 'Poet cat' },
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('offers no key to replace for a connection without one', async () => {
    open();
    const card = await screen.findByRole('article', { name: 'Whisker mini' });
    expect(within(card).queryByRole('button', { name: 'Replace key' })).toBeNull();
  });

  it('sends the date a new key is valid until with the connection', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ connections: [] });
    await user.click(await screen.findByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an AI connection' });
    await user.click(within(dialog).getByRole('radio', { name: /Anthropic/ }));
    await user.type(within(dialog).getByLabelText(/^Key(?! valid)/), 'sk-catnip');
    fireEvent.change(within(dialog).getByLabelText(/Key valid until/), {
      target: { value: '2027-03-21' },
    });
    await user.type(within(dialog).getByRole('combobox', { name: /Model/ }), 'haiku-cat');
    await user.keyboard('{Tab}');
    await user.click(within(dialog).getByRole('button', { name: 'Add and check' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/settings/ai-connections',
          body: expect.objectContaining({ key: 'sk-catnip', keyValidUntil: '2027-03-21' }),
        }),
      ),
    );
  });
});
