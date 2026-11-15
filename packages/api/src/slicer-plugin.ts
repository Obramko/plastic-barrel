import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A slicer plugin the farm serves (OrcaSlicer plugin design, "Versions and updates"). */
export interface SlicerPlugin {
  /** The file name a download is saved as. */
  fileName: string;
  /** The version its header names. */
  version: string;
  bytes: Buffer;
}

/** Where the OrcaSlicer plugin sits in the repository and in the image. */
export const ORCA_PLUGIN_PATH = fileURLToPath(
  new URL('../../orca-plugin/plastic_barrel_orca.py', import.meta.url),
);

/**
 * The version in a plugin's PEP 723 header: `version = "…"` in its `[tool.orcaslicer.plugin]` table,
 * as OrcaSlicer reads it. Null when the header or the version is missing.
 */
export function pluginVersion(source: string): string | null {
  const header = /^# \/\/\/ script\r?\n((?:#.*\r?\n)*?)# \/\/\/\r?$/m.exec(source);
  if (header === null) return null;
  let inTable = false;
  for (const raw of header[1]?.split(/\r?\n/) ?? []) {
    const line = raw.replace(/^# ?/, '').trim();
    if (line.startsWith('[')) {
      inTable = line === '[tool.orcaslicer.plugin]';
      continue;
    }
    const match = inTable ? /^version\s*=\s*"([^"]+)"$/.exec(line) : null;
    if (match !== null) return match[1] ?? null;
  }
  return null;
}

/** Reads the OrcaSlicer plugin at `path`; null when the file is missing or has no version. */
export function loadSlicerPlugin(path: string = ORCA_PLUGIN_PATH): SlicerPlugin | null {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    return null;
  }
  const version = pluginVersion(bytes.toString('utf8'));
  return version === null ? null : { fileName: 'plastic_barrel_orca.py', version, bytes };
}
