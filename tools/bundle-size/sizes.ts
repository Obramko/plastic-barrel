/** One entry of Vite's build manifest; only the fields the closure needs. */
export interface ManifestChunk {
  file: string;
  imports?: string[];
  /** Other pages; never followed. */
  dynamicImports?: string[];
}
export type Manifest = Record<string, ManifestChunk>;

/** A page: the manifest keys it starts from, and its budget in kB of gzip. */
export interface PageBudget {
  modules: string[];
  maxKB: number;
}

export interface PageSize {
  name: string;
  kB: number;
  files: number;
  maxKB: number;
  /** Manifest keys of `modules` the build does not have; a page that names one fails. */
  missing: string[];
}

/**
 * The translated messages the build split off the chunks (`.vite/messages.json`): per chunk file
 * that loads some before it runs, the messages file of each language.
 */
export type MessageParts = Record<string, Record<string, string>>;

/**
 * Each page's size: the files reachable through static imports, and with `messages` the messages
 * file of the language for each of them that loads one, summed once each with `sizeOf`.
 */
export function pageSizes(
  manifest: Manifest,
  pages: Record<string, PageBudget>,
  sizeOf: (file: string) => number,
  messages?: { parts: MessageParts; locale: string },
): PageSize[] {
  return Object.entries(pages).map(([name, { modules, maxKB }]) => {
    const missing = modules.filter((key) => !(key in manifest));
    const files = new Set<string>();
    const seen = new Set<string>();
    const queue = modules.filter((key) => key in manifest);
    while (queue.length > 0) {
      const key = queue.pop() as string;
      if (seen.has(key)) continue;
      seen.add(key);
      const chunk = manifest[key];
      if (!chunk) continue;
      files.add(chunk.file);
      const part = messages?.parts[chunk.file]?.[messages.locale];
      if (part !== undefined) files.add(part);
      queue.push(...(chunk.imports ?? []));
    }
    const bytes = [...files].reduce((sum, file) => sum + sizeOf(file), 0);
    return { name, kB: Math.round(bytes / 100) / 10, files: files.size, maxKB, missing };
  });
}
