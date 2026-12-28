import { archiveOf, type ProjectRequest, Projects } from '@plastic-barrel/fill';

/** What the page asks of the worker that holds its projects. */
export type ProjectCall =
  | { kind: 'source'; versionId: string; file: Uint8Array; plate: number }
  | { kind: 'settings'; versionId: string; file: Uint8Array }
  | { kind: 'write'; requests: ProjectRequest[] };

const projects = new Projects();

function answer(call: ProjectCall): unknown {
  switch (call.kind) {
    case 'source':
      return projects.openSource(call.versionId, call.file, call.plate);
    case 'settings':
      return projects.openSettings(call.versionId, call.file);
    case 'write': {
      const files = projects.write(call.requests);
      return { files, archive: files.length > 1 ? archiveOf(files) : null };
    }
  }
}

self.onmessage = ({ data }: MessageEvent<{ id: number; call: ProjectCall }>) => {
  try {
    self.postMessage({ id: data.id, value: answer(data.call) });
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) });
  }
};
