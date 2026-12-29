import {
  archiveOf,
  type BarePrinter,
  type ProjectFile,
  type ProjectRequest,
  Projects,
} from '@plastic-barrel/fill';

/** What the page asks of the worker that holds its projects. */
export type ProjectCall =
  | { kind: 'source'; versionId: string; file: Uint8Array; plate: number }
  | { kind: 'settings'; versionId: string; file: Uint8Array; plate: number | null }
  | { kind: 'bare'; printer: BarePrinter }
  | { kind: 'write'; requests: ProjectRequest[] }
  | { kind: 'archive'; files: ProjectFile[] };

const projects = new Projects();

function answer(call: ProjectCall): unknown {
  switch (call.kind) {
    case 'source':
      return projects.openSource(call.versionId, call.file, call.plate);
    case 'settings':
      return projects.openSettings(call.versionId, call.file, call.plate);
    case 'bare':
      return projects.openBare(call.printer);
    case 'write': {
      const files = projects.write(call.requests);
      return { files, archive: files.length > 1 ? archiveOf(files) : null };
    }
    case 'archive':
      return archiveOf(call.files);
  }
}

self.onmessage = ({ data }: MessageEvent<{ id: number; call: ProjectCall }>) => {
  try {
    self.postMessage({ id: data.id, value: answer(data.call) });
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) });
  }
};
