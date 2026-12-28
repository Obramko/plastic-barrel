import { zipSync } from 'fflate';
import {
  brimOf,
  heightOf,
  type Outline,
  openProject,
  outlineOf,
  type Placement,
  type Point,
  type Project,
  ProjectError,
  type ProjectPlate,
  type Settings,
  writeProject,
} from 'platenest';
import { grow } from './grow.ts';

/** What the page knows of a part of the source plate; its mesh stays where the project was opened. */
export interface SourcePart {
  name: string;
  /** Copies on the source plate. */
  copies: number;
  outline: Outline;
  /** The outline with its brim around it, which is what must not touch another part. */
  footprint: Outline;
  /** Whether the slicer decides on the brim, so the footprint is without one. */
  automaticBrim: boolean;
  height: number;
  filaments: number[];
}

export interface Source {
  parts: SourcePart[];
  settings: Settings;
}

/** Why a project cannot be used. `plate`: the version's plate is not in it. */
export type ProjectProblem = 'not_3mf' | 'too_large' | 'damaged' | 'no_plates' | 'plate';

export type Opened<T> = { ok: true; value: T } | { ok: false; problem: ProjectProblem };

export interface ProjectRequest {
  /** The name of the file. */
  file: string;
  /** The version whose settings it gets. */
  versionId: string;
  /** Indexes of the parts of the source plate; a placement's item is an index into them. */
  parts: number[];
  beds: Array<{ name: string; placements: readonly Placement[] }>;
  /** Where the corner of the laid out bed is on the slicer's bed. */
  offset: Point;
}

export interface ProjectFile {
  name: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/**
 * The projects of one page: the source, whose parts are laid out, and those that give settings.
 * Reading and writing them takes seconds for a large mesh, so it belongs in a worker.
 */
export class Projects {
  #source: { project: Project; plate: ProjectPlate } | null = null;
  readonly #settings = new Map<string, Project>();

  /** Opens the source; `plate` is the number of the plate its version was sliced from. */
  openSource(versionId: string, file: Uint8Array, plate: number): Opened<Source> {
    return opened(() => {
      const project = openProject(file);
      const found = project.plates.find((candidate) => candidate.number === plate);
      if (found === undefined || found.parts.length === 0) return null;
      this.#source = { project, plate: found };
      this.#settings.set(versionId, project);
      const parts = found.parts.map((part) => {
        const outline = outlineOf(part.mesh);
        const brim = brimOf(project.settings, part);
        return {
          name: part.name,
          copies: part.copies,
          outline,
          footprint: grow(outline, brim ?? 0),
          automaticBrim: brim === null,
          height: heightOf(part.mesh),
          filaments: part.filaments,
        };
      });
      return { parts, settings: project.settings };
    });
  }

  /** Opens another version's project for its settings. */
  openSettings(versionId: string, file: Uint8Array): Opened<Settings> {
    return opened(() => {
      const project = openProject(file);
      this.#settings.set(versionId, project);
      return project.settings;
    });
  }

  write(requests: readonly ProjectRequest[]): ProjectFile[] {
    const source = this.#source;
    if (source === null) throw new Error('the source project is not open');
    return requests.map(({ file, versionId, parts, beds, offset: [dx, dy] }) => {
      const bytes = writeProject(
        source.project,
        source.plate,
        parts.map((index) => source.plate.parts[index] as ProjectPlate['parts'][number]),
        beds.map(({ name, placements }) => ({
          name,
          placements: placements.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
        })),
        this.#settings.get(versionId),
      );
      return { name: file, bytes: bytes as Uint8Array<ArrayBuffer> };
    });
  }
}

/** One archive of several projects. They are compressed already, so it only stores them. */
export function archiveOf(files: readonly ProjectFile[]): Uint8Array<ArrayBuffer> {
  return zipSync(Object.fromEntries(files.map(({ name, bytes }) => [name, bytes])), {
    level: 0,
  }) as Uint8Array<ArrayBuffer>;
}

function opened<T>(read: () => T | null): Opened<T> {
  try {
    const value = read();
    return value === null ? { ok: false, problem: 'plate' } : { ok: true, value };
  } catch (error) {
    if (error instanceof ProjectError) return { ok: false, problem: error.code };
    // A mesh or a transform the project should not have, or an archive the browser has no memory for.
    if (error instanceof RangeError) return { ok: false, problem: 'damaged' };
    throw error;
  }
}
