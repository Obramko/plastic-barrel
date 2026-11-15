/**
 * Splits the translated messages along the chunks of the build, so a page loads only the messages
 * its code can show.
 *
 * The catalogs stay one `.po` file per language for translators. At build time each chunk that is
 * loaded on its own (the entry and every chunk the app imports with `import()`) gets the messages
 * of the modules it brings with it, read from the `#:` references of the catalog, as one small JSON
 * file per language. The chunk names those files first thing:
 *
 * - the entry only names them; `main.tsx` loads them in the first screen's language before it
 *   renders (`loadLocale` in `src/i18n/i18n.ts`);
 * - a lazy chunk names them and waits, with a top-level `await`, until they are loaded in the
 *   language shown, so its code never renders a message that is not there yet.
 *
 * A lazy chunk leaves out the messages of the entry's chunks, which are always loaded first. The
 * dev server and the tests do not use this plugin: they load the whole catalog.
 */
import { createHash } from 'node:crypto';
import { dirname, posix, relative } from 'node:path';
import { createCompiledCatalog, getCatalogs } from '@lingui/cli/api';
import { getConfig } from '@lingui/conf';
import type { Plugin, Rolldown } from 'vite';

/** The part of a chunk the split needs. */
export interface ChunkGraphNode {
  isEntry: boolean;
  isDynamicEntry: boolean;
  /** Chunks this one imports statically, by the same keys as the graph. */
  imports: string[];
  moduleIds: string[];
}

/**
 * The message ids each chunk loaded on its own needs before it runs: those of every module in it
 * and in the chunks it imports statically. A lazy chunk leaves out what the entries load; a chunk
 * that needs nothing is left out.
 */
export function rootMessages(
  chunks: Record<string, ChunkGraphNode>,
  idsOf: (moduleId: string) => readonly string[],
): Map<string, Set<string>> {
  const closure = (start: string): Set<string> => {
    const seen = new Set<string>();
    const queue = [start];
    while (queue.length > 0) {
      const key = queue.pop() as string;
      if (seen.has(key) || chunks[key] === undefined) continue;
      seen.add(key);
      queue.push(...(chunks[key]?.imports ?? []));
    }
    return seen;
  };
  const idsIn = (keys: Iterable<string>, without: ReadonlySet<string> = new Set()) => {
    const ids = new Set<string>();
    for (const key of keys) {
      if (without.has(key)) continue;
      for (const module of chunks[key]?.moduleIds ?? [])
        for (const id of idsOf(module)) ids.add(id);
    }
    return ids;
  };
  const entries = Object.keys(chunks).filter((key) => chunks[key]?.isEntry);
  const loadedFirst = new Set(entries.flatMap((key) => [...closure(key)]));
  const roots = new Map<string, Set<string>>();
  for (const [key, chunk] of Object.entries(chunks)) {
    if (!chunk.isEntry && !chunk.isDynamicEntry) continue;
    const ids = chunk.isEntry ? idsIn(closure(key)) : idsIn(closure(key), loadedFirst);
    if (ids.size > 0) roots.set(key, ids);
  }
  return roots;
}

/** What the plugin needs from the catalog: where each message is used, and its translations. */
interface Catalog {
  locales: string[];
  /** Message ids by the file that uses them, relative to the Lingui root. */
  idsByFile: Map<string, string[]>;
  /** Per language, each message's translation. */
  translations: Map<string, Record<string, string>>;
}

async function readCatalog(configPath: string): Promise<Catalog> {
  const config = getConfig({ configPath });
  const idsByFile = new Map<string, string[]>();
  const translations = new Map<string, Record<string, string>>(
    config.locales.map((locale) => [locale, {}]),
  );
  for (const catalog of await getCatalogs(config)) {
    const source = (await catalog.read(config.sourceLocale)) ?? {};
    for (const [id, message] of Object.entries(source)) {
      if (message.obsolete) continue;
      for (const [file] of message.origin ?? []) {
        const ids = idsByFile.get(file) ?? [];
        ids.push(id);
        idsByFile.set(file, ids);
      }
    }
    for (const locale of config.locales) {
      const { messages } = await catalog.getTranslations(locale, {
        sourceLocale: config.sourceLocale,
        fallbackLocales: config.fallbackLocales ?? false,
      });
      Object.assign(translations.get(locale) ?? {}, messages);
    }
  }
  return { locales: config.locales, idsByFile, translations };
}

/** A file name that changes with its content, so the service worker may keep it forever. */
function hashed(locale: string, source: string): string {
  const hash = createHash('sha256').update(source).digest('base64url').slice(0, 10);
  return `assets/messages-${locale}-${hash}.json`;
}

export function messageParts({ configPath }: { configPath: string }): Plugin {
  let catalog: Catalog;
  let writesManifest = false;
  let root = '';
  /** Per output, the message ids of each chunk loaded on its own. */
  const roots = new WeakMap<object, Map<string, Set<string>>>();
  /** Messages files to emit, by file name. */
  const files = new Map<string, string>();
  /** Per chunk (preliminary file name), its messages file per language. */
  const parts = new Map<string, Record<string, string>>();

  const idsOf = (moduleId: string): readonly string[] =>
    catalog.idsByFile.get(relative(root, moduleId.split('?')[0] ?? '').replaceAll('\\', '/')) ?? [];

  return {
    name: 'pb-message-parts',
    apply: 'build',
    configResolved(config) {
      writesManifest = Boolean(config.build.manifest);
    },
    async buildStart() {
      files.clear();
      parts.clear();
      root = dirname(configPath);
      catalog = await readCatalog(configPath);
    },
    renderChunk(code, chunk, _options, meta) {
      let byRoot = roots.get(meta.chunks);
      if (byRoot === undefined) {
        byRoot = rootMessages(meta.chunks, idsOf);
        roots.set(meta.chunks, byRoot);
      }
      const ids = byRoot.get(chunk.fileName);
      if (ids === undefined) return null;
      const part: Record<string, string> = {};
      for (const locale of catalog.locales) {
        const all = catalog.translations.get(locale) ?? {};
        const messages = Object.fromEntries([...ids].map((id) => [id, all[id] ?? '']));
        const { source, errors } = createCompiledCatalog(locale, messages, { namespace: 'json' });
        if (errors.length > 0)
          this.error(`Messages of ${locale} do not compile: ${errors.map((e) => e.id).join(', ')}`);
        const fileName = hashed(locale, source);
        files.set(fileName, source);
        part[locale] = fileName;
      }
      parts.set(chunk.fileName, part);
      const from = posix.dirname(chunk.fileName);
      const urls = Object.entries(part)
        .map(([locale, file]) => {
          const path = JSON.stringify(posix.relative(from, file));
          return `${JSON.stringify(locale)}: new URL(${path}, import.meta.url).href`;
        })
        .join(', ');
      const name = `(globalThis.__pbMessageParts ??= []).push({ ${urls} });\n`;
      const wait = chunk.isEntry ? '' : 'await globalThis.__pbLoadMessageParts?.();\n';
      return name + wait + code;
    },
    generateBundle(_options, bundle) {
      for (const [fileName, source] of files) this.emitFile({ type: 'asset', fileName, source });
      if (!writesManifest) return;
      const manifest: Record<string, Record<string, string>> = {};
      for (const file of Object.values(bundle)) {
        if (file.type !== 'chunk') continue;
        const part = parts.get((file as Rolldown.OutputChunk).preliminaryFileName);
        if (part !== undefined) manifest[file.fileName] = part;
      }
      this.emitFile({
        type: 'asset',
        fileName: '.vite/messages.json',
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      });
    },
  };
}
