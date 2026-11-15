import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Rolldown } from 'vite';
import { describe, expect, it } from 'vitest';
import { messageParts, rootMessages } from './message-parts.ts';

// Paths as strings: under happy-dom, URL objects are not the ones node:url accepts.
const app = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/cat-app');

/** Builds the cat toy app with the plugin, in memory. */
async function buildCatApp(): Promise<Rolldown.OutputBundle> {
  const result = await build({
    root: app,
    configFile: false,
    logLevel: 'silent',
    plugins: [messageParts({ configPath: join(app, 'lingui.config.js') })],
    build: { write: false, manifest: true, minify: false },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (output === undefined || !('output' in output)) throw new Error('no build output');
  return Object.fromEntries(output.output.map((file) => [file.fileName, file]));
}

function chunk(bundle: Rolldown.OutputBundle, name: string): Rolldown.OutputChunk {
  const found = Object.values(bundle).find(
    (file): file is Rolldown.OutputChunk => file.type === 'chunk' && file.name === name,
  );
  if (found === undefined) throw new Error(`no chunk ${name}`);
  return found;
}

/** The translated messages of a language that a chunk loads before it runs, or none. */
function messagesOf(bundle: Rolldown.OutputBundle, name: string, locale: string): string[] {
  const code = chunk(bundle, name).code;
  const file = code.match(new RegExp(`"(messages-${locale}-[\\w-]+\\.json)"`))?.[1];
  if (file === undefined) return [];
  const asset = bundle[`assets/${file}`];
  if (asset?.type !== 'asset') throw new Error(`the build lacks ${file}`);
  const { messages } = JSON.parse(String(asset.source)) as { messages: Record<string, unknown> };
  return Object.values(messages).map(String).sort();
}

describe('messageParts', () => {
  it('gives the entry the messages of every module it loads before it runs', async () => {
    const bundle = await buildCatApp();
    expect(messagesOf(bundle, 'index', 'uk')).toEqual(['Привіт, котику']);
    expect(messagesOf(bundle, 'index', 'en')).toEqual(['Hello, cat']);
  });

  it('gives a lazy chunk the messages of its modules and of the chunks it imports', async () => {
    const bundle = await buildCatApp();
    expect(messagesOf(bundle, 'wand', 'uk')).toEqual(['Вудка для кота', "Затискач з пір'ям"]);
    expect(messagesOf(bundle, 'mouse', 'uk')).toEqual(["Затискач з пір'ям", 'Лазерна миша']);
  });

  it('makes a lazy chunk wait for its messages, and the entry only name them', async () => {
    const bundle = await buildCatApp();
    expect(chunk(bundle, 'wand').code).toMatch(/^await globalThis\.__pbLoadMessageParts/m);
    expect(chunk(bundle, 'index').code).toContain('__pbMessageParts');
    expect(chunk(bundle, 'index').code).not.toContain('await globalThis.__pbLoadMessageParts');
  });

  it('leaves a chunk without messages alone', async () => {
    const bundle = await buildCatApp();
    expect(chunk(bundle, 'bell').code).not.toContain('__pbMessageParts');
  });

  it('lists the messages of each chunk for the size check when the build writes a manifest', async () => {
    const bundle = await buildCatApp();
    const asset = bundle['.vite/messages.json'];
    if (asset?.type !== 'asset') throw new Error('no .vite/messages.json');
    const parts = JSON.parse(String(asset.source)) as Record<string, Record<string, string>>;
    const entry = chunk(bundle, 'index').fileName;
    expect(Object.keys(parts[entry] ?? {})).toEqual(['en', 'uk']);
    for (const file of Object.values(parts).flatMap((part) => Object.values(part)))
      expect(bundle[file]?.type).toBe('asset');
  });
});

describe('rootMessages', () => {
  const ids: Record<string, string[]> = {
    '/cat/main.js': ['hello'],
    '/cat/wand.js': ['wand'],
    '/cat/feather.js': ['feather'],
    '/cat/mouse.js': ['mouse'],
  };
  const idsOf = (module: string) => ids[module] ?? [];
  const chunks = {
    'index.js': {
      isEntry: true,
      isDynamicEntry: false,
      imports: ['react.js'],
      moduleIds: ['/cat/main.js'],
    },
    'react.js': {
      isEntry: false,
      isDynamicEntry: false,
      imports: [],
      moduleIds: ['/cat/react.js'],
    },
    'wand.js': {
      isEntry: false,
      isDynamicEntry: true,
      imports: ['feather.js', 'react.js'],
      moduleIds: ['/cat/wand.js'],
    },
    'mouse.js': {
      isEntry: false,
      isDynamicEntry: true,
      imports: ['feather.js', 'index.js'],
      moduleIds: ['/cat/mouse.js'],
    },
    'feather.js': {
      isEntry: false,
      isDynamicEntry: false,
      imports: [],
      moduleIds: ['/cat/feather.js'],
    },
  };

  it('gives each chunk that is loaded on its own the messages of what it imports', () => {
    const roots = rootMessages(chunks, idsOf);
    expect([...(roots.get('index.js') ?? [])]).toEqual(['hello']);
    expect([...(roots.get('wand.js') ?? [])].sort()).toEqual(['feather', 'wand']);
    expect([...(roots.get('mouse.js') ?? [])].sort()).toEqual(['feather', 'mouse']);
    expect(roots.has('feather.js')).toBe(false);
    expect(roots.has('react.js')).toBe(false);
  });

  it('leaves out of a lazy chunk the messages the entry has loaded already', () => {
    const roots = rootMessages(
      { ...chunks, 'index.js': { ...chunks['index.js'], imports: ['feather.js'] } },
      idsOf,
    );
    expect([...(roots.get('wand.js') ?? [])]).toEqual(['wand']);
  });
});
