import { relative, resolve } from 'node:path';

/** What this plugin reads of a file the build writes. */
interface Written {
  type: 'asset' | 'chunk';
  fileName: string;
  originalFileNames?: string[];
  source?: string | Uint8Array;
}

/** The width and height a PNG says it has, or null for another kind of file. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * Writes `screenshots.json` beside the site: where the build put each screenshot of `root`, the
 * folder of the pages, and its size; the build adds a hash to each name. The farm's server shows a screenshot in an answer by it.
 */
export function screenshotList(root: string) {
  const dir = resolve(root, 'screenshots');
  return {
    name: 'pb-screenshot-list',
    generateBundle(
      this: { emitFile: (file: { type: 'asset'; fileName: string; source: string }) => unknown },
      _options: unknown,
      bundle: Record<string, Written>,
    ) {
      const list: Record<string, { file: string; width: number; height: number }> = {};
      for (const { type, fileName, originalFileNames = [], source } of Object.values(bundle)) {
        const size = type === 'asset' && source instanceof Uint8Array ? pngSize(source) : null;
        if (size === null) continue;
        for (const from of originalFileNames) {
          list[relative(dir, resolve(root, from))] = { file: fileName, ...size };
        }
      }
      this.emitFile({ type: 'asset', fileName: 'screenshots.json', source: JSON.stringify(list) });
    },
  };
}
