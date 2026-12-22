import { Readable } from 'node:stream';
import type { DocSection } from '@plastic-barrel/core';
import { IMAGE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { newToken } from '../auth/tokens.ts';
import { type PrintFarm, printFarm } from '../print-test-support.ts';
import type { SubjectFacts } from '../questions/facts.ts';
import { until } from '../test-until.ts';

let farm: PrintFarm;
let extension: string;
let attic: string;
const sessions: Record<string, string> = {};
const cats: Record<string, string> = {};
const connections: Record<string, string> = {};

/** A request a provider got: which model, and what it was told. */
interface Asked {
  model: string;
  system: string;
  user: string;
  /** The pictures that came with it, as data addresses. */
  images: string[];
}
let asked: Asked[] = [];
/** The provider's answers to the next requests, in order: JSON, or a response. */
let answers: (object | Response | 'never')[] = [];
let ownFacts: SubjectFacts | null = null;

type ContentPart = { text?: string; image_url?: { url: string } };

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init);
  const body = (await request.json()) as {
    model: string;
    messages: { role: string; content: string | ContentPart[] }[];
  };
  const parts = (role: string): ContentPart[] => {
    const content = body.messages.find((one) => one.role === role)?.content ?? '';
    return typeof content === 'string' ? [{ text: content }] : content;
  };
  const said = (role: string) =>
    parts(role)
      .flatMap(({ text }) => text ?? [])
      .join('');
  asked.push({
    model: body.model,
    system: said('system'),
    user: said('user'),
    images: parts('user').flatMap(({ image_url }) => image_url?.url ?? []),
  });
  const next = answers.shift();
  if (next === 'never') {
    // Not `request.signal`: once the request is garbage collected, that one never aborts.
    const signal = init?.signal;
    return new Promise((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason));
    });
  }
  if (next instanceof Response) return next;
  return new Response(
    JSON.stringify({
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: JSON.stringify(next ?? {}) },
        },
      ],
    }),
    { headers: { 'content-type': 'application/json' } },
  );
}) as typeof fetch;

const section = (language: 'en' | 'uk', heading: string, anchor: string, text: string) =>
  ({
    page: 'getting-started/spoolman',
    language,
    title: language === 'en' ? 'Connect Spoolman' : 'Підключіть Spoolman',
    heading,
    anchor,
    text,
  }) satisfies DocSection;
const docsPages = [
  {
    ...section(
      'en',
      '2. Add Spoolman to the farm',
      'add',
      'Open Farm settings and press Add Spoolman.',
    ),
    pictures: [
      { file: 'en/spoolman.png', alt: 'The Spoolman section' },
      { file: 'en/not-built.png', alt: 'A picture the site does not have' },
    ],
  },
  section('uk', '2. Додайте Spoolman', 'dodaite', 'Натисніть кнопку «Додати Spoolman».'),
];

const docsScreenshots = new Map([
  ['en/spoolman.png', { path: '/docs/assets/spoolman.x1.png', width: 800, height: 600 }],
]);

const sort = (kind: string, topics: string[] = [], question = 'What is Luna doing?') => ({
  kind,
  topics,
  question,
  search: 'Spoolman',
});

function send(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  who: string,
  payload?: object,
) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: sessions[who] as string },
    ...(payload === undefined ? {} : { payload }),
  });
}
const ask = (question: string, who = 'socks', subject?: object) =>
  send('POST', '/api/questions', who, { question, ...(subject === undefined ? {} : { subject }) });
const askFrom = (address: string, actor: string | null, question: string, subject?: object) =>
  farm.t.app.inject({
    method: 'POST',
    url: `/api/channel-links/telegram/${address}/questions${actor === null ? '' : `?actor=${actor}`}`,
    headers: { authorization: `Bearer ${extension}` },
    payload: { question, ...(subject === undefined ? {} : { subject }) },
  });

async function use(name: 'farm_questions' | 'docs_questions', connection: string | null) {
  const reply = await send('PUT', `/api/settings/ai-uses/${name}`, 'whiskers', {
    connectionId: connection === null ? null : connections[connection],
  });
  expect(reply.statusCode, reply.body).toBe(204);
}

async function link(who: string, address: string, chatKind: 'private' | 'group', actor?: string) {
  const code = await send('POST', '/api/channel-links/codes', who, { channel: 'telegram' });
  const redeemed = await farm.t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${extension}` },
    payload: {
      channel: 'telegram',
      address,
      code: code.json().code,
      chatKind,
      ...(actor === undefined ? {} : { actor }),
    },
  });
  expect(redeemed.statusCode, redeemed.body).toBe(200);
}

beforeAll(async () => {
  farm = await printFarm({
    aiFetch: fakeFetch,
    // Roomy, as a busy machine reads slowly; two tests wait them out.
    aiLimitMs: 4000,
    collectMs: 1500,
    docsPages,
    docsScreenshots,
    subjectFacts: async (to) => (ownFacts === null ? null : ownFacts(to)),
  });
  const { t } = farm;
  await t.accounts.createRole('asker', {
    labels: { en: 'Asker' },
    permissions: ['questions.ask'],
  });
  await t.accounts.createRole('watcher', {
    labels: { en: 'Watcher' },
    permissions: ['printers.view'],
  });
  for (const [who, role] of [
    ['whiskers', 'admin'],
    ['socks', 'operator'],
    ['nala', 'viewer'],
    ['simba', 'watcher'],
    ['felix', 'asker'],
  ] as const) {
    await t.createUser(who, 'meow-meow-meow', [role]);
    sessions[who] = await t.login(who, 'meow-meow-meow');
  }
  attic = (await t.locations.create({ name: 'Attic', timeZone: null })).id;
  const { id: shelf } = await t.places.create({
    name: 'Attic table',
    kind: 'table',
    rows: 1,
    columns: 1,
    locationId: attic,
  });
  cats.luna = (await farm.addPrinter('Luna')).id;
  cats.tiger = (
    await farm.addPrinter('Tiger', { placement: { placeId: shelf, row: 0, column: 0 } })
  ).id;
  for (const name of ['farm', 'docs']) {
    const made = await send('POST', '/api/settings/ai-connections', 'whiskers', {
      name: `The ${name} model`,
      preset: 'openrouter',
      model: `${name}-model`,
      acceptsImages: false,
      key: 'catnip',
    });
    connections[name] = made.json().id;
  }
  const token = await send('POST', '/api/tokens', 'whiskers', {
    name: 'telegram',
    permissions: ['channels.link'],
  });
  extension = token.json().token;
  await link('socks', '7001', 'private', '7001');
  await link('nala', '7002', 'private', '7002');
  await link('simba', '7003', 'private', '7003');
  await link('whiskers', '-100', 'group');
  await link('felix', '-200', 'group');
});

beforeEach(async () => {
  asked = [];
  answers = [];
  ownFacts = null;
  // Past the ten minutes a conversation lasts.
  farm.t.clock.advance(11 * 60_000);
  await use('farm_questions', 'farm');
  await use('docs_questions', 'docs');
});

afterAll(async () => {
  await farm?.close();
});

describe('a question about the farm', () => {
  it('is sorted, answered from the farm’s data by its connection, and changes nothing', async () => {
    answers = [
      sort('farm', ['printers']),
      { answer: 'Luna is free.', used: ['F1'], advice: 'Feed the cat.' },
    ];
    const reply = await ask('what does Luna do?');
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.json()).toEqual({
      outcome: 'answered',
      answer: 'Luna is free.',
      answerParts: [
        { kind: 'paragraph', spans: [{ text: 'Luna is free.', bold: false, path: null }] },
      ],
      adviceParts: [],
      advice: null,
      cameras: [],
      pages: [],
      retryAt: null,
      reason: null,
    });
    expect(asked.map(({ model }) => model)).toEqual(['farm-model', 'farm-model']);
    expect(asked[0]?.user).toContain('what does Luna do?');
    expect(asked[0]?.user).not.toContain('Tiger');
    expect(asked[1]?.user).toContain('- Luna (Farm)');
    expect(asked[1]?.user).toContain('- Tiger (Attic');
  });

  it('is not known when the answer has a time that is in no block', async () => {
    answers = [sort('farm', ['printers']), { answer: 'Luna ends at 18:43.', used: ['F1'] }];
    expect((await ask('until when?')).json()).toMatchObject({ outcome: 'unknown', answer: null });
  });

  it('is not known when the person may not see what it needs', async () => {
    answers = [sort('farm', ['orders', 'queues'])];
    expect((await ask('what is ordered?', 'felix')).json().outcome).toBe('unknown');
    expect(asked).toHaveLength(1);
    expect(asked[0]?.user).not.toContain('- orders:');
  });

  it('is answered knowing who asks, in a chat too', async () => {
    answers = [sort('farm', ['printers']), { answer: 'You are socks.', used: ['F2'] }];
    expect((await ask('who am I?')).json().answer).toBe('You are socks.');
    expect(asked[0]?.user).toContain('asked by "socks"');
    expect(asked[1]?.user).toContain('mean socks');

    answers = [sort('farm', ['printers']), { answer: 'Luna is free.', used: ['F1'] }];
    await askFrom('7001', null, 'what is free for me?');
    expect(asked[2]?.user).toMatch(/asked by "\w+"/);
    farm.t.clock.advance(11 * 60_000);
  });

  it('keeps three questions for ten minutes, for the person in one place', async () => {
    answers = [sort('farm', ['printers']), { answer: 'Luna is free.', used: ['F1'] }];
    await ask('what does Luna do?');
    answers = [sort('farm', ['printers']), { answer: 'Tiger is free.', used: ['F1'] }];
    await ask('and Tiger?');
    expect(asked[2]?.user).toContain('answered "Luna is free."');
    expect(asked[3]?.user).not.toContain('Luna is free.');

    answers = [sort('off_topic'), sort('off_topic'), sort('off_topic')];
    await ask('and Tiger?', 'nala');
    await askFrom('7001', null, 'and Tiger?');
    farm.t.clock.advance(11 * 60_000);
    await ask('and Tiger?');
    for (const { user } of asked.slice(4)) expect(user).not.toContain('Luna is free.');
    expect(asked).toHaveLength(7);
  });
});

describe('a question about the manager', () => {
  it('goes to the documentation’s connection, without the farm’s data, and names the page', async () => {
    answers = [
      sort('how_to', ['printers'], 'How do I add Spoolman?'),
      { answer: 'Press Add Spoolman.', used: ['D1'] },
    ];
    const reply = await ask('how do I add it?');
    expect(reply.json()).toMatchObject({
      outcome: 'answered',
      answer: 'Press Add Spoolman.',
      pages: [
        {
          title: 'Connect Spoolman',
          heading: '2. Add Spoolman to the farm',
          path: '/docs/getting-started/spoolman#add',
        },
      ],
    });
    expect(asked[1]?.model).toBe('docs-model');
    expect(asked[1]?.user).toContain('press Add Spoolman');
    expect(asked[1]?.user).not.toMatch(/Luna|Tiger/);
  });

  it('sends another connection the person’s own words, not the farm’s completion of them', async () => {
    const completed = 'How do I pause Luna, which prints for whiskers?';
    const said = [sort('how_to', [], completed), { answer: 'Press Add Spoolman.', used: ['D1'] }];
    answers = [...said];
    await ask('and how do I pause it?');
    expect(asked[1]?.model).toBe('docs-model');
    expect(asked[1]?.user).toContain('and how do I pause it?');
    expect(asked[1]?.user).not.toMatch(/Luna|whiskers/);

    // The connection that answers about the farm knows the conversation already.
    await use('docs_questions', 'farm');
    answers = [...said];
    await ask('and how do I pause it?');
    expect(asked[3]?.user).toContain(completed);
  });

  it('is answered in Ukrainian from the Ukrainian pages', async () => {
    await send('PUT', '/api/settings/mine', 'nala', { language: 'uk' });
    answers = [
      sort('how_to', [], 'Як додати Spoolman?'),
      { answer: 'Натисніть «Додати Spoolman».', used: ['D1'] },
    ];
    const { pages } = (await ask('як додати?', 'nala')).json();
    expect(pages[0]?.path).toBe('/docs/uk/getting-started/spoolman#dodaite');
    expect(asked[1]?.user).toContain('Write in Ukrainian');
    await send('PUT', '/api/settings/mine', 'nala', { language: 'en' });
  });

  it('never comes in Russian: the model is asked once more, then the farm says it does not know', async () => {
    const russian = { answer: 'Luna свободна, это всё.', used: ['F1'] };
    answers = [sort('farm', ['printers']), russian, { answer: 'Luna вільна.', used: ['F1'] }];
    expect((await ask('шо там Luna?')).json()).toMatchObject({
      outcome: 'answered',
      answer: 'Luna вільна.',
    });
    expect(asked).toHaveLength(3);
    expect(asked[2]?.user).toContain('was in Russian');

    answers = [sort('farm', ['printers']), russian, russian];
    expect((await ask('шо там Luna?')).json()).toMatchObject({ outcome: 'unknown', answer: null });
    expect(asked).toHaveLength(6);
  });

  it('says that it only answers when asked to do something', async () => {
    answers = [
      sort('action', [], 'Add a spool'),
      { answer: 'I only answer. Press Add Spoolman.', used: ['D1'] },
    ];
    expect((await ask('add a spool')).json().outcome).toBe('answered');
    expect(asked[1]?.user).toContain('you only answer and change nothing');
  });
});

describe('the look of an answer', () => {
  const words = (text: string, more: object = {}) => ({ text, bold: false, path: null, ...more });
  const said = [
    '1. Open [Farm settings](A10).',
    '2. Press **Add Spoolman**, see [the page](D1).',
    '[P1]',
    '[P2]',
    '3. Read <b>https://mice.example/x</b> or [this](https://mice.example/y).',
  ].join('\n');

  it('is lines, bold words, links and pictures of the farm, beside the plain text', async () => {
    answers = [sort('how_to'), { answer: said, used: ['D1'] }];
    const reply = (await ask('how do I add Spoolman?', 'whiskers')).json();
    expect(reply.answer).toBe(
      '1. Open Farm settings.\n2. Press Add Spoolman, see the page.\n3. Read <b></b> or this.',
    );
    expect(reply.answerParts).toEqual([
      {
        kind: 'step',
        number: 1,
        spans: [words('Open '), words('Farm settings', { path: '/settings' }), words('.')],
      },
      {
        kind: 'step',
        number: 2,
        spans: [
          words('Press '),
          words('Add Spoolman', { bold: true }),
          words(', see '),
          words('the page', { path: '/docs/getting-started/spoolman#add' }),
          words('.'),
        ],
      },
      {
        kind: 'picture',
        picture: {
          path: '/docs/assets/spoolman.x1.png',
          alt: 'The Spoolman section',
          width: 800,
          height: 600,
        },
      },
      { kind: 'step', number: 3, spans: [words('Read <b></b> or this.')] },
    ]);
    expect(asked[1]?.user).toContain('P1 (D1): The Spoolman section');
    expect(asked[1]?.user).not.toMatch(/not have|\/docs|\/settings/);
  });

  it('has no link to a page the person may not open, and tells the model nothing of that', async () => {
    answers = [sort('how_to'), { answer: said, used: ['D1'] }];
    const reply = (await ask('how do I add Spoolman?', 'felix')).json();
    expect(reply.answerParts[0].spans).toEqual([words('Open Farm settings.')]);
    const told = asked[1]?.user;
    answers = [sort('how_to'), { answer: said, used: ['D1'] }];
    await ask('how do I add Spoolman?', 'whiskers');
    expect(asked[3]?.user).toBe(told);
  });

  it('links to the printer the question is about, whose address stays here', async () => {
    ownFacts = async () => ({ summary: 'printer Luna, idle', blocks: [] });
    answers = [
      sort('at_printer'),
      { answer: 'Open [its page](A12) and press Add Spoolman.', used: ['D1'] },
    ];
    const reply = await ask('how do I change it?', 'socks', { type: 'printer', id: cats.luna });
    expect(reply.json().answerParts[0].spans[1]).toEqual(
      words('its page', { path: `/printers/${cats.luna}` }),
    );
    expect(asked[1]?.user).not.toContain(cats.luna);
  });

  it('gives general advice its lines, and no link or picture', async () => {
    answers = [
      sort('printing'),
      { answer: null, used: [], advice: '**Dry** it, [so](D1).\n[P1]\n- Twice' },
    ];
    const reply = (await ask('why does it string?')).json();
    expect(reply).toMatchObject({
      answer: null,
      answerParts: [],
      advice: 'Dry it, so.\n\n- Twice',
    });
    expect(reply.adviceParts).toEqual([
      { kind: 'paragraph', spans: [words('Dry', { bold: true }), words(' it, so.')] },
      { kind: 'bullet', spans: [words('Twice')] },
    ]);
  });
});

describe('the pictures of what an answer is about', () => {
  const shown = async (reply: Promise<{ json: () => { answerParts: { kind: string }[] } }>) =>
    (await reply).json().answerParts.filter(({ kind }) => kind === 'picture');
  const pngOf = async (name: string) => {
    const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(name)]);
    return (await farm.t.files.put(Readable.from([bytes]), IMAGE_KIND)).sha256;
  };
  const picture = async (versionId: string, name: string) => {
    const sha256 = await pngOf(name);
    await farm.t.database.db
      .transaction()
      .execute((trx) => farm.t.plateFiles.attach(trx, versionId, 'thumbnail', sha256));
    return `/api/plate-versions/${versionId}/files/thumbnail`;
  };
  const prints = (printerId: string, printerName: string, versionId: string) =>
    farm.t.runs.create({
      printerId,
      printerName,
      versionId,
      source: 'manager',
      startedBy: null,
      path: 'toys/wand.gcode',
      // The simulated printer itself stands idle, so the facts tell of a print only while it starts.
      state: 'starting',
      yields: { [farm.handle]: 4 },
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: farm.t.clock.now(),
    });
  let first: string;
  let second: string;
  let ofPart: string;

  beforeAll(async () => {
    const plate = await farm.plateOf('Wand handles');
    first = await picture(plate.versionId, 'wand 1');
    second = await picture(await farm.versionAdded(plate.id), 'wand 2');
    await farm.plateOf('Scratching post');
    const sha256 = await pngOf('a handle');
    await farm.t.parts.setPicture(farm.handle, sha256);
    ofPart = `/api/images/${sha256}`;
    await prints(cats.luna as string, 'Luna', plate.versionId);
  });
  afterAll(async () => {
    await farm.t.database.db.deleteFrom('print_runs').execute();
  });

  const says = (id: string) => ({ answer: `It is this one.\n[${id}]`, used: ['F1'] });

  it('are of the plates and parts the facts name; the AI reads what they show, not where', async () => {
    answers = [sort('farm', ['catalog']), says('P1')];
    const made = await shown(ask('what does the plate Wand handles look like?'));
    expect(made).toEqual([
      {
        kind: 'picture',
        picture: { path: second, alt: 'Wand handles', width: null, height: null },
      },
    ]);
    const told = asked[1]?.user ?? '';
    expect(told).toMatch(/P\d: the plate "Wand handles"\n/);
    expect(told).toMatch(/P\d: the part "Wand handle"\n/);
    // A plate whose file had no picture.
    expect(told).not.toContain('P3');
    expect(told).not.toMatch(/\/api\/|[0-9a-f]{64}/);
    expect(asked[1]?.images).toEqual([]);
  });

  it('show the version a printer prints now, only where the facts tell of that print', async () => {
    answers = [sort('farm', ['printers']), says('P1')];
    expect(await shown(ask('what does Luna print?'))).toMatchObject([
      { picture: { path: first, alt: 'Wand handles v1' } },
    ]);
    expect(asked[1]?.user).toContain(
      'P1: what Luna prints now: the plate "Wand handles", version 1',
    );
    answers = [sort('farm', ['catalog']), says('P3')];
    expect(await shown(ask('what plates are there?'))).toEqual([]);
    expect(asked[3]?.user).not.toContain('Luna prints now');
  });

  it('are opened with the same sign-in as before', async () => {
    for (const url of [first, ofPart]) {
      expect((await send('GET', url, 'socks')).statusCode).toBe(200);
      expect((await farm.t.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
  });

  it('of parts are not offered to a person who could not open them', async () => {
    answers = [sort('farm', ['catalog']), says('P1')];
    await ask('what plates are there?', 'felix');
    expect(asked[1]?.user).toContain('the plate "Wand handles"');
    expect(asked[1]?.user).not.toContain('the part "');
  });

  it('are not offered with a question about the manager, whose AI gets nothing of the farm', async () => {
    answers = [sort('how_to'), { answer: 'Press Add Spoolman.\n[P2]', used: ['D1'] }];
    expect(await shown(ask('how do I add Wand handles?'))).toEqual([]);
    expect(asked[1]?.user).not.toContain('the plate "');
  });

  it('keep to the printers of the group’s location', async () => {
    const url = '/api/channel-links/telegram/-100/settings';
    const now = await send('GET', url, 'whiskers');
    await send('PUT', url, 'whiskers', { ...now.json(), locationId: attic });
    answers = [sort('farm', ['printers']), says('P1')];
    const reply = await askFrom('-100', '7001', 'what does Luna print?');
    await send('PUT', url, 'whiskers', now.json());
    expect(reply.json().outcome).toBe('answered');
    expect(asked[1]?.user).toContain('Tiger');
    expect(asked[1]?.user).not.toContain('Wand handles');
    expect(await shown(Promise.resolve(reply))).toEqual([]);
  });
});

describe('what the camera of a printer sees', () => {
  const show = (question = 'Show me Luna', topics: string[] = []) => ({
    ...sort('farm', topics, question),
    camera: true,
  });
  const luna = () => farm.sims[0] as (typeof farm.sims)[number];
  const tiger = () => farm.sims[1] as (typeof farm.sims)[number];
  const camerasOf = async (reply: Promise<{ json: () => { cameras: object[] } }>) =>
    (await reply).json().cameras;
  const setCamera = async (
    id: string,
    sim: (typeof farm.sims)[number],
    cameras: Record<string, unknown>[],
  ) => {
    sim.setWebcams(cameras);
    await until('the cameras', () => {
      const seen = farm.t.farm.view(id)?.cameras ?? [];
      return (
        JSON.stringify(seen.map(({ name }) => name)) === JSON.stringify(cameras.map((c) => c.name))
      );
    });
  };
  const working = (name: string) => ({
    name,
    stream_url: '/webcam/?action=stream',
    snapshot_url: '/webcam/?action=snapshot',
  });
  const picture = expect.stringMatching(/^data:image\/jpeg;base64,\/9j\//);

  beforeAll(async () => {
    await setCamera(cats.luna as string, luna(), [working('Whisker cam')]);
    await setCamera(cats.tiger as string, tiger(), [working('Attic cam')]);
  });
  afterAll(async () => {
    await setCamera(cats.luna as string, luna(), []);
    await setCamera(cats.tiger as string, tiger(), []);
  });

  it('comes with the answer to a person who asks to see it, and never goes to the AI', async () => {
    answers = [show(), { answer: 'Luna is free.\n[P1]', used: ['F1'] }];
    const reply = (await ask('show me Luna')).json();
    expect(reply).toMatchObject({ outcome: 'answered', answer: 'Luna is free.' });
    expect(reply.cameras).toEqual([
      {
        printer: 'Luna',
        image: picture,
        width: 320,
        height: 240,
        takenAt: farm.t.clock.now().toISOString(),
        failure: null,
      },
    ]);
    // The state of the printers is there although the first request named no topic.
    expect(asked[1]?.user).toContain('- Luna (Farm)');
    expect(asked[1]?.user).toContain('P1: what the camera of Luna sees now');
    expect(asked[1]?.user).not.toContain('the camera of Tiger');
    expect(asked[1]?.user).not.toMatch(/\/api\/|webcam|base64/);
    expect(asked[1]?.images).toEqual([]);
  });

  it('is not shown to a person who did not ask to see it, whatever the answer says', async () => {
    const before = luna().httpRequests.length;
    for (const camera of [false, undefined, 'yes']) {
      answers = [
        { ...sort('farm', ['printers']), camera },
        { answer: 'Luna is free.\n[P1]\n[P2]', used: ['F1'] },
      ];
      expect(await camerasOf(ask('what is Luna printing?'))).toEqual([]);
      expect(asked.at(-1)?.user).not.toContain('the camera of');
    }
    expect(luna().httpRequests.slice(before)).not.toContain('GET /webcam/');
  });

  it('comes to "show me" with a name also when the AI does not see the wish in it', async () => {
    answers = [
      { ...sort('off_topic'), camera: false },
      { answer: 'Luna is free.', used: ['F1'] },
    ];
    expect(await camerasOf(ask('Show me Luna!'))).toMatchObject([{ printer: 'Luna' }]);
    answers = [sort('farm', ['printers']), { answer: 'It is empty.\n[P1]', used: ['F1'] }];
    expect(await camerasOf(ask('show me Luna’s queue'))).toEqual([]);
  });

  it('is of the printer the person named, also when the AI rewrites the question to another', async () => {
    answers = [show('Show me Tiger'), { answer: 'Tiger is free.\n[P2]', used: ['F1'] }];
    expect(await camerasOf(ask('show me Luna'))).toMatchObject([{ printer: 'Luna' }]);
    expect(asked[1]?.user).not.toContain('Show me Tiger');
  });

  it('comes also when the answer forgets it, or is none', async () => {
    answers = [show(), { answer: 'Luna is free.', used: ['F1'] }];
    expect(await camerasOf(ask('show me Luna'))).toMatchObject([{ printer: 'Luna' }]);
    answers = [show(), { answer: null, used: [] }];
    const reply = (await ask('show me Luna')).json();
    expect(reply).toMatchObject({
      outcome: 'answered',
      answer: null,
      answerParts: [],
      cameras: [{ printer: 'Luna', failure: null }],
    });
  });

  it('is of the printer the answer picks when the question does not write its name', async () => {
    answers = [show('Покажи Тигра'), { answer: 'It is free.\n[P2]', used: ['F1'] }];
    expect(await camerasOf(ask('покажи Тигра'))).toMatchObject([{ printer: 'Tiger' }]);
    answers = [show('Show me Simba'), { answer: null, used: [] }];
    expect((await ask('show me Simba')).json()).toMatchObject({ outcome: 'unknown', cameras: [] });
  });

  it('is of the printer the question is asked about', async () => {
    ownFacts = async () => ({
      summary: 'printer Tiger',
      blocks: [{ title: 'Tiger', text: 'Idle.' }],
    });
    answers = [show('Show me the camera'), { answer: 'It is free.', used: ['F1'] }];
    const reply = ask('show it to me', 'socks', { type: 'printer', id: cats.tiger });
    expect(await camerasOf(reply)).toMatchObject([{ printer: 'Tiger' }]);
  });

  it('needs the permission to see printers', async () => {
    answers = [show(), { answer: 'Luna is free.\n[P1]', used: ['F1'] }];
    expect(await camerasOf(ask('show me Luna', 'felix'))).toEqual([]);
    expect(asked[0]?.user).not.toContain('"camera"');
  });

  it('in a group is only of the location it follows', async () => {
    const url = '/api/channel-links/telegram/-100/settings';
    const now = await send('GET', url, 'whiskers');
    await send('PUT', url, 'whiskers', { ...now.json(), locationId: attic });
    answers = [show(), { answer: 'No.\n[P2]', used: ['F1'] }, show('Show me Tiger'), {}];
    const other = await camerasOf(askFrom('-100', '7001', 'show me Luna'));
    const own = await camerasOf(askFrom('-100', '7001', 'show me Tiger'));
    await send('PUT', url, 'whiskers', now.json());
    expect(other).toEqual([]);
    expect(asked[1]?.user).not.toContain('the camera of Luna');
    expect(own).toMatchObject([{ printer: 'Tiger', image: picture }]);
  });

  it('in a group needs what the person who linked it may see', async () => {
    answers = [show(), { answer: 'Luna.\n[P1]', used: ['F1'] }];
    const reply = await askFrom('-200', '7001', 'show me Luna');
    expect(reply.statusCode).toBe(200);
    expect(reply.json().cameras).toEqual([]);
  });

  it('that does not answer, is off or is not there leaves the answer and says why', async () => {
    const says = [show(), { answer: 'Luna is free.\n[P1]', used: ['F1'] }];
    const failed = (failure: string) => [
      { printer: 'Luna', image: null, width: null, height: null, takenAt: null, failure },
    ];
    const cases: [Record<string, unknown>[], string][] = [
      [[{ name: 'Dead cam', snapshot_url: 'http://127.0.0.1:1/x.jpg' }], 'no_answer'],
      [[{ ...working('Nap cam'), enabled: false }], 'no_camera'],
      [[], 'no_camera'],
    ];
    for (const [cameras, failure] of cases) {
      await setCamera(cats.luna as string, luna(), cameras);
      answers = [...says];
      const reply = (await ask('show me Luna')).json();
      expect(reply).toMatchObject({ outcome: 'answered', answer: 'Luna is free.' });
      expect(reply.cameras).toEqual(failed(failure));
    }
    await setCamera(cats.luna as string, luna(), [working('Whisker cam')]);
  });

  it('is hidden with the camera in the printer’s settings', async () => {
    const hide = (cameras: string[]) =>
      send('PUT', `/api/printers/${cats.luna}/hidden-cameras`, 'whiskers', { cameras });
    expect((await hide(['Whisker cam'])).statusCode).toBeLessThan(300);
    answers = [show(), { answer: 'Luna is free.\n[P1]', used: ['F1'] }];
    const shown = await camerasOf(ask('show me Luna'));
    await hide([]);
    expect(shown).toMatchObject([{ image: null, failure: 'no_camera' }]);
  });

  it('is offered neither with a how-to nor by the documentation’s connection', async () => {
    answers = [
      { ...sort('how_to'), camera: true },
      { answer: 'Press Add Spoolman.', used: ['D1'] },
    ];
    expect(await camerasOf(ask('how do I add Luna’s camera?'))).toEqual([]);
    await use('farm_questions', null);
    answers = [show()];
    expect((await ask('show me Luna')).json().outcome).toBe('farm_off');
    expect(asked.at(-1)?.user).not.toContain('"camera"');
  });

  it('is remembered as shown, so that a question can go on from it', async () => {
    answers = [show(), { answer: null, used: [] }];
    await ask('show me Luna');
    answers = [sort('off_topic')];
    await ask('and Tiger?');
    expect(asked.at(-1)?.user).toContain('the picture from the camera of Luna');
  });
});

describe('a question about work at a printer', () => {
  const steps = { answer: 'Press Add Spoolman.', used: ['D1'], advice: 'Keep the nozzle hot.' };

  it('is answered from the documentation, with advice beside it and none of the farm’s data', async () => {
    answers = [sort('at_printer', ['printers'], 'How do I change the spool on Luna?'), steps];
    expect((await ask('how do I change the spool?')).json()).toMatchObject({
      outcome: 'answered',
      answer: 'Press Add Spoolman.',
      advice: 'Keep the nozzle hot.',
      pages: [{ path: '/docs/getting-started/spoolman#add' }],
    });
    expect(asked[1]?.model).toBe('docs-model');
    expect(asked[1]?.user).toContain('press Add Spoolman');
    expect(asked[1]?.user).toContain('never replaces');
    expect(asked[1]?.user).not.toMatch(/Luna|Tiger|socks/);
  });

  it('points to the documentation when its questions are off, and gives no advice instead', async () => {
    await use('docs_questions', null);
    answers = [sort('at_printer')];
    const reply = (await ask('how do I change the spool?')).json();
    expect(reply).toMatchObject({ outcome: 'docs_off', answer: null, advice: null });
    expect(reply.pages[0]?.path).toBe('/docs/getting-started/spoolman#add');
    expect(asked).toHaveLength(1);
  });

  it('gets the documentation also when it is taken for one about printing', async () => {
    answers = [sort('printing'), steps];
    expect((await ask('how do I change the spool?')).json()).toMatchObject({
      answer: 'Press Add Spoolman.',
      pages: [{ path: '/docs/getting-started/spoolman#add' }],
    });
    expect(asked[1]?.model).toBe('farm-model');
    expect(asked[1]?.user).toContain('press Add Spoolman');
  });

  it('asked on the printer’s page, brings the printer only to the farm’s connection', async () => {
    ownFacts = async () => ({
      summary: 'printer Luna, idle',
      blocks: [{ title: 'Luna', text: 'Black yarn is loaded.' }],
    });
    answers = [sort('at_printer'), { ...steps, used: ['D1'] }];
    const reply = await ask('how do I change it?', 'socks', { type: 'printer', id: cats.luna });
    expect(reply.json()).toMatchObject({ answer: 'Press Add Spoolman.' });
    expect(asked[1]?.model).toBe('farm-model');
    expect(asked[1]?.user).toContain('Black yarn');
    expect(asked[1]?.user).toContain('press Add Spoolman');
  });
});

describe('a question that holds a secret', () => {
  it('never reaches the AI, from the app or a chat, and does not count', async () => {
    const { value } = newToken();
    const pasted = `Open this link: https://farm.example/reset-password#${value} what is it for?`;
    for (const reply of [
      await ask(pasted),
      await ask(pasted, 'socks', { type: 'printer', id: cats.luna }),
      await askFrom('7001', null, pasted),
      await askFrom('-100', '7001', pasted),
    ]) {
      expect(reply.statusCode, reply.body).toBe(200);
      expect(reply.json()).toMatchObject({ outcome: 'secret', answer: null, advice: null });
      expect(reply.body).not.toContain(value);
    }
    expect(asked).toEqual([]);
    // Nor does a later question bring it along as part of the conversation.
    answers = [sort('off_topic')];
    await ask('and what is it for?');
    expect(asked).toHaveLength(1);
    expect(JSON.stringify(asked)).not.toContain(value);
  });
});

describe('what is switched off', () => {
  it('sends nothing while both kinds are off', async () => {
    await use('farm_questions', null);
    await use('docs_questions', null);
    expect((await ask('what is free?')).json().outcome).toBe('not_used');
    expect(asked).toEqual([]);
    expect((await send('GET', '/api/questions', 'simba')).json()).toEqual({
      farm: null,
      docs: null,
      photos: false,
    });
  });

  it('points to the documentation when only the farm’s questions are on', async () => {
    await use('docs_questions', null);
    answers = [sort('how_to')];
    const reply = (await ask('how do I add it?')).json();
    expect(reply).toMatchObject({ outcome: 'docs_off', answer: null });
    expect(reply.pages[0]?.path).toBe('/docs/getting-started/spoolman#add');
    expect(asked).toHaveLength(1);
    expect((await send('GET', '/api/questions', 'nala')).json()).toEqual({
      farm: 'The farm model',
      docs: null,
      photos: false,
    });
  });

  it('says so about the farm, and offers no topic, when only the documentation’s are on', async () => {
    await use('farm_questions', null);
    answers = [sort('farm', ['printers'])];
    expect((await ask('what is free?')).json().outcome).toBe('farm_off');
    expect(asked[0]).toMatchObject({ model: 'docs-model' });
    expect(asked[0]?.user).toContain('none can be read');
    const subject = { type: 'printer', id: cats.luna };
    expect((await ask('why?', 'socks', subject)).json().outcome).toBe('farm_off');
    expect(asked).toHaveLength(1);
  });

  it('keeps answers from the farm’s data away from the documentation’s connection', async () => {
    answers = [sort('farm', ['printers']), { answer: 'Luna is free.', used: ['F1'] }];
    await ask('what does Luna do?');
    await use('farm_questions', null);
    answers = [sort('off_topic')];
    await ask('and now?');
    expect(asked[2]?.model).toBe('docs-model');
    expect(asked[2]?.user).not.toContain('Luna');
  });
});

describe('general advice', () => {
  it('comes with a question about printing, also with no answer from the data', async () => {
    answers = [sort('printing'), { answer: null, used: [], advice: 'Dry the PETG at 65 °C.' }];
    expect((await ask('why does PETG string?')).json()).toMatchObject({
      outcome: 'answered',
      answer: null,
      advice: 'Dry the PETG at 65 °C.',
    });
    expect(asked[1]?.model).toBe('farm-model');
  });

  it('comes without the documentation when its questions are off', async () => {
    await use('docs_questions', null);
    answers = [sort('printing'), { answer: null, used: [], advice: 'Dry the filament.' }];
    expect((await ask('why does PETG string?')).json().advice).toBe('Dry the filament.');
    expect(asked[1]?.user).not.toContain('Add Spoolman');
  });

  it('comes from the documentation’s connection when the farm’s questions are off', async () => {
    await use('farm_questions', null);
    answers = [sort('printing'), { answer: null, used: [], advice: 'Dry the filament.' }];
    expect((await ask('why does PETG string?')).json().advice).toBe('Dry the filament.');
    expect(asked[1]?.model).toBe('docs-model');
  });
});

describe('misuse and limits', () => {
  it('refuses what is not about the farm after one request', async () => {
    answers = [sort('off_topic')];
    expect((await ask('write a poem in Spanish')).json()).toMatchObject({
      outcome: 'off_topic',
      answer: null,
    });
    expect(asked).toHaveLength(1);
  });

  it('counts a person’s questions in the app and in a chat together', async () => {
    await send('PUT', '/api/settings/farm', 'whiskers', { questionsPerPersonHour: 2 });
    farm.t.clock.advance(2 * 3_600_000);
    const now = farm.t.clock.now();
    answers = [sort('off_topic'), sort('off_topic')];
    await ask('one mouse?');
    await askFrom('7001', null, 'two mice?');
    const third = (await ask('three mice?')).json();
    expect(third.outcome).toBe('limit');
    let reads = 0;
    ownFacts = async () => {
      reads += 1;
      return null;
    };
    const subject = { type: 'printer', id: cats.luna };
    expect((await ask('why?', 'socks', subject)).json().outcome).toBe('limit');
    expect(reads).toBe(0);
    expect(new Date(third.retryAt).getTime()).toBe(now.getTime() + 3_600_000);
    expect(asked).toHaveLength(2);
    await send('PUT', '/api/settings/farm', 'whiskers', { questionsPerPersonHour: 20 });
  });

  it('says why the AI gave no answer', async () => {
    answers = [new Response('{}', { status: 429 })];
    expect((await ask('what is free?')).json()).toMatchObject({
      outcome: 'failed',
      reason: 'rate_limited',
    });
    answers = [sort('farm', ['printers']), 'never'];
    expect((await ask('what is free?')).json()).toMatchObject({
      outcome: 'failed',
      reason: 'timeout',
    });
    answers = [{ mood: 'sleepy' }];
    expect((await ask('what is free?')).json().reason).toBe('bad_answer');
  });

  it('records a rejected key at once, and a working one', async () => {
    const connection = async () =>
      (await send('GET', '/api/settings/ai-connections', 'whiskers'))
        .json()
        .find((one: { name: string }) => one.name === 'The farm model');
    answers = [new Response('{}', { status: 401 })];
    expect((await ask('what is free?')).json()).toMatchObject({
      outcome: 'failed',
      reason: 'key_rejected',
    });
    expect((await connection()).keyRejectedAt).toEqual(expect.any(String));
    answers = [sort('off_topic')];
    expect((await ask('one mouse?')).json().outcome).toBe('off_topic');
    expect((await connection()).keyRejectedAt).toBeNull();
  });
});

describe('who may ask', () => {
  it('needs the permission, in the app and in a chat', async () => {
    expect((await ask('what is free?', 'simba')).statusCode).toBe(403);
    expect((await askFrom('7003', null, 'what is free?')).statusCode).toBe(403);
    expect((await ask('   ')).statusCode).toBe(400);
    expect(asked).toEqual([]);
  });

  it('finds a group’s person by their private chat', async () => {
    const stranger = await askFrom('-100', '9999', 'what is free?');
    expect(stranger.statusCode).toBe(404);
    expect(stranger.json().code).toBe('link_not_found');
    answers = [sort('farm', ['printers']), { answer: 'Luna is free.', used: ['F1'] }];
    expect((await askFrom('-100', '7001', 'what is free?')).json().outcome).toBe('answered');
  });

  it('answers a group only what the group may see too', async () => {
    answers = [sort('farm', ['printers'])];
    expect((await askFrom('-200', '7001', 'what is free?')).json().outcome).toBe('unknown');
    expect(asked[0]?.user).not.toContain('- printers:');
  });

  it('keeps to the location a group follows', async () => {
    const url = '/api/channel-links/telegram/-100/settings';
    const now = await send('GET', url, 'whiskers');
    const saved = await send('PUT', url, 'whiskers', { ...now.json(), locationId: attic });
    expect(saved.statusCode, saved.body).toBeLessThan(300);
    answers = [sort('farm', ['printers']), { answer: 'Tiger is free.', used: ['F1'] }];
    await askFrom('-100', '7001', 'what is free?');
    expect(asked[1]?.user).toContain('Tiger');
    expect(asked[1]?.user).not.toContain('- Luna');
  });
});

describe('a photo with a question', () => {
  const bytes = (text: string) => [...new TextEncoder().encode(text)];
  const segment = (marker: number, data: number[]) => [0xff, marker, 0, data.length + 2, ...data];
  const picture = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 3, 0xff, 0xd9];
  const base64 = (parts: number[]) => Buffer.from([0xff, 0xd8, ...parts]).toString('base64');
  const photo = base64([...segment(0xe1, bytes('Exif 50.45N')), ...picture]);
  const clean = `data:image/jpeg;base64,${base64(picture)}`;

  const withPhoto = (sent = photo, more: object = {}) =>
    send('POST', '/api/questions', 'socks', { question: 'why the gaps?', photo: sent, ...more });
  const allow = async (value: 'on' | 'off') => {
    const reply = await send('PUT', '/api/settings/farm', 'whiskers', {
      questionsAllowPhotos: value,
    });
    expect(reply.statusCode, reply.body).toBeLessThan(300);
  };
  const seesImages = async (acceptsImages: boolean) => {
    const url = `/api/settings/ai-connections/${connections.farm}`;
    const reply = await send('PATCH', url, 'whiskers', { acceptsImages });
    expect(reply.statusCode, reply.body).toBeLessThan(300);
  };

  beforeEach(async () => {
    await allow('on');
    await seesImages(true);
  });
  afterAll(async () => {
    await allow('off');
    await seesImages(false);
  });

  it('goes to the request that answers, without the place it was taken, and is then forgotten', async () => {
    answers = [
      sort('printing', [], 'Why are there gaps?'),
      { answer: null, used: [], advice: 'The walls are too thin.' },
      sort('printing'),
      { answer: null, used: [], advice: 'Yes.' },
    ];
    expect((await withPhoto()).json()).toMatchObject({
      outcome: 'answered',
      advice: 'The walls are too thin.',
    });
    expect(asked[0]?.user).toContain('A photo is attached.');
    expect(asked[0]?.images).toEqual([]);
    expect(asked[1]?.images).toEqual([clean]);
    await ask('sure?');
    expect(asked.slice(2).flatMap(({ images }) => images)).toEqual([]);
  });

  it('stays here when its caption holds a secret, from the app and a chat', async () => {
    const { value } = newToken();
    const question = `what is https://farm.example/reset-password#${value} for?`;
    const fromChat = await farm.t.app.inject({
      method: 'POST',
      url: '/api/channel-links/telegram/7001/questions',
      headers: { authorization: `Bearer ${extension}` },
      payload: { question, photo },
    });
    for (const reply of [await withPhoto(photo, { question }), fromChat]) {
      expect(reply.json(), reply.body).toMatchObject({ outcome: 'secret' });
    }
    expect(asked).toEqual([]);
  });

  it('goes only to the connection for the farm’s data, also with a how-to', async () => {
    answers = [sort('how_to'), { answer: 'Press Add Spoolman.', used: ['D1'] }];
    expect((await withPhoto()).json().outcome).toBe('answered');
    expect(asked[1]).toMatchObject({ model: 'farm-model', images: [clean] });
    await use('farm_questions', null);
    expect((await withPhoto()).json().code).toBe('photos_not_supported');
    expect(asked).toHaveLength(2);
  });

  it('comes from a chat too', async () => {
    answers = [sort('printing'), { answer: null, used: [], advice: 'Too thin.' }];
    const reply = await farm.t.app.inject({
      method: 'POST',
      url: '/api/channel-links/telegram/7001/questions',
      headers: { authorization: `Bearer ${extension}` },
      payload: { question: 'why the gaps?', photo },
    });
    expect(reply.json()).toMatchObject({ outcome: 'answered', advice: 'Too thin.' });
    expect(asked[1]?.images).toEqual([clean]);
  });

  it('is refused while the farm does not allow it or its connection takes none', async () => {
    const photos = async () => (await send('GET', '/api/questions', 'nala')).json().photos;
    expect(await photos()).toBe(true);
    await seesImages(false);
    expect(await photos()).toBe(false);
    expect((await withPhoto()).json().code).toBe('photos_not_supported');
    await allow('off');
    await seesImages(true);
    expect(await photos()).toBe(false);
    const refused = await withPhoto();
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'photos_not_allowed']);
    expect(asked).toEqual([]);
  });

  it('is refused when it is no JPEG or too large', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const refused = await withPhoto(png);
    expect([refused.statusCode, refused.json().code]).toEqual([400, 'photo_not_jpeg']);
    expect((await withPhoto('<svg>')).statusCode).toBe(400);
    const large = Buffer.alloc(3 * 1024 * 1024 + 1, 1).toString('base64');
    expect((await withPhoto(large)).statusCode).toBe(413);
    expect((await withPhoto(large.repeat(2))).statusCode).toBe(413);
    expect(asked).toEqual([]);
  });

  it('is in no warning and no error of the log', async () => {
    const lines = ['warn', 'error'] as const;
    const spies = lines.map((level) => vi.spyOn(farm.t.app.log, level));
    answers = [new Response('{}', { status: 500 })];
    expect((await withPhoto()).json().outcome).toBe('failed');
    await withPhoto('AAAA');
    const written = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    expect(written).not.toContain(photo.slice(0, 20));
    for (const spy of spies) spy.mockRestore();
  });
});

describe('a question about one printer', () => {
  const subject = () => ({ type: 'printer', id: cats.luna });
  const facts: SubjectFacts = async () => ({
    summary: 'printer Luna, stopped by a hairball',
    blocks: [{ title: 'The stop', text: 'Hairball in the nozzle at 14:05.' }],
  });

  it('brings the subject to both requests, and may carry advice', async () => {
    ownFacts = facts;
    answers = [
      sort('farm', ['printers'], 'Why did Luna stop?'),
      { answer: 'A hairball at 14:05.', used: ['F1'], advice: 'Brush the cat.' },
    ];
    expect((await ask('why?', 'socks', subject())).json()).toMatchObject({
      outcome: 'answered',
      answer: 'A hairball at 14:05.',
      advice: 'Brush the cat.',
    });
    expect(asked[0]?.user).toContain('stopped by a hairball');
    expect(asked[0]?.user).not.toContain('14:05');
    expect(asked[1]?.user).toContain('<block id="F1" title="The stop">');
    expect(asked[1]?.user).toContain('<block id="F2" title="Printers now">');
  });

  it('sends the subject only to the farm’s connection, with the pages of a how-to', async () => {
    ownFacts = facts;
    answers = [sort('how_to'), { answer: 'Press Add Spoolman.', used: ['D1'] }];
    expect((await ask('how do I fix it?', 'socks', subject())).json().pages).toHaveLength(1);
    expect(asked[1]?.model).toBe('farm-model');
    expect(asked[1]?.user).toContain('Hairball');
  });

  it('is not found for a person or a group that may not see it, and sends nothing', async () => {
    const reply = await ask('why?', 'socks', subject());
    expect(reply.statusCode).toBe(404);
    expect(reply.json().code).toBe('subject_not_found');
    expect((await askFrom('-100', '7001', 'why?', subject())).statusCode).toBe(404);
    expect(asked).toEqual([]);
  });

  it('keeps a conversation of its own', async () => {
    ownFacts = facts;
    answers = [sort('farm'), { answer: 'A hairball.', used: ['F1'] }, sort('off_topic')];
    await ask('why?', 'socks', subject());
    await ask('why?', 'socks', { type: 'printer', id: cats.tiger });
    expect(asked[2]?.user).not.toContain('A hairball.');
  });

  it('answers without the facts when they do not come in time', async () => {
    let stopped = false;
    ownFacts = ({ signal }) => {
      signal.addEventListener('abort', () => {
        stopped = true;
      });
      return new Promise(() => {});
    };
    answers = [sort('printing'), { answer: null, used: [], advice: 'Look at the nozzle.' }];
    expect((await ask('why?', 'socks', subject())).json().advice).toBe('Look at the nozzle.');
    expect(stopped).toBe(true);
    expect(asked[1]?.user).toContain('This could not be read now.');
  });
});

it('writes no question and no answer into the log', async () => {
  const warned = vi.spyOn(farm.t.app.log, 'warn');
  ownFacts = async () => {
    throw new Error('The basket is out of reach');
  };
  answers = [
    sort('farm', [], 'Where is the purple yarn?'),
    { answer: 'The purple yarn is under the sofa.', used: ['F1'] },
  ];
  const reply = await ask('where is my purple yarn?', 'socks', { type: 'printer', id: cats.luna });
  expect(reply.json().outcome).toBe('answered');
  expect(warned).toHaveBeenCalledOnce();
  expect(warned.mock.calls[0]?.[1]).toBe('Could not read the subject for a question');
  expect(JSON.stringify(warned.mock.calls)).not.toContain('yarn');
  warned.mockRestore();
});
