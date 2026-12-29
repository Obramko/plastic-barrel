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
  type ProjectPart,
  type ProjectPlate,
  type Settings,
  writeProject,
} from 'platenest';
import { type BarePrinter, bareId, bareProject, bareSearch } from './bare.ts';
import { grow } from './grow.ts';
import { carriedSettings, platesOf, type SamePart, samePart } from './part-settings.ts';
import { type PlacedAs, prepare, withPausesOf } from './prepare.ts';

/** What the settings of a version make of a part. */
export interface PartRoom {
  /** The outline with its brim around it, which is what must not touch another part. */
  footprint: Outline;
  /** Whether the slicer decides on the brim, so the footprint is without one. */
  automaticBrim: boolean;
  filaments: number[];
}

/** What the page knows of a part of the source plate; its mesh stays where the project was opened. */
export interface SourcePart extends PartRoom {
  name: string;
  /** Copies on the source plate. */
  copies: number;
  outline: Outline;
  height: number;
}

export interface Source {
  parts: SourcePart[];
  settings: Settings;
}

/** The settings of a version, and what they make of the parts of the source plate, in their order. */
export interface VersionSettings {
  settings: Settings;
  parts: PartRoom[];
}

/** Why a project cannot be used. `plate`: the version's plate is not in it. */
export type ProjectProblem = 'not_3mf' | 'too_large' | 'damaged' | 'no_plates' | 'plate';

export type Opened<T> = { ok: true; value: T } | { ok: false; problem: ProjectProblem };

export interface ProjectRequest {
  /** The name of the file. */
  file: string;
  /** The version whose settings it gets, or the `bareId` of a printer without any. */
  versionId: string;
  /** Indexes of the parts of the source plate; a placement's item is an index into them. */
  parts: number[];
  /** What the objects of these parts are called; null, or left out, for the source's own name. */
  names?: ReadonlyArray<string | null>;
  /** A project without settings has `copies` whatever this says. */
  as: PlacedAs;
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
  #source: {
    versionId: string;
    project: Project;
    plate: ProjectPlate;
    outlines: Outline[];
  } | null = null;
  readonly #settings = new Map<
    string,
    { project: Project; plates: ProjectPlate[]; isBare: boolean }
  >();

  /** Opens the source; `plate` is the number of the plate its version was sliced from. */
  openSource(versionId: string, file: Uint8Array, plate: number): Opened<Source> {
    return opened(() => {
      const project = openProject(file);
      const found = project.plates.find((candidate) => candidate.number === plate);
      if (found === undefined || found.parts.length === 0) return null;
      const outlines = found.parts.map(({ mesh }) => outlineOf(mesh));
      this.#source = { versionId, project, plate: found, outlines };
      const parts = found.parts.map((part, index) => {
        const outline = outlines[index] as Outline;
        return {
          name: part.name,
          copies: part.copies,
          outline,
          height: heightOf(part.mesh),
          ...roomOf(outline, project.settings, part),
        };
      });
      return { parts, settings: project.settings };
    });
  }

  /** Opens another version's project for its settings, once the source is open. */
  openSettings(versionId: string, file: Uint8Array, plate: number | null): Opened<VersionSettings> {
    const source = this.#open();
    return opened(() => {
      const project = openProject(file);
      const plates = platesOf(project, plate);
      this.#settings.set(versionId, { project, plates, isBare: false });
      const { settings } = project;
      const carried = { ...settings, ...carriedSettings(source.project.settings, settings) };
      const parts = source.plate.parts.map((part, index) => {
        const outline = source.outlines[index] as Outline;
        const same = samePart(part, plates)?.part;
        if (same === undefined) return roomOf(outline, carried, part);
        // A part painted in every colour stays so.
        const colours = source.project.settings.filament_type;
        const painted =
          Array.isArray(colours) && colours.length > 1 && part.filaments.length === colours.length;
        const { filaments } = painted ? part : same;
        return roomOf(outline, settings, { ...part, settings: same.settings, filaments });
      });
      return { settings, parts };
    });
  }

  /**
   * What a project without settings makes of the parts, once the source is open. It is known by its
   * `bareId`.
   */
  openBare(printer: BarePrinter): VersionSettings {
    const source = this.#open();
    const project = bareProject(printer);
    this.#settings.set(bareId(printer), { project, plates: [], isBare: true });
    return {
      settings: bareSearch(project.settings, source.project.settings),
      parts: source.plate.parts.map((part, index) =>
        roomOf(source.outlines[index] as Outline, {}, part),
      ),
    };
  }

  write(requests: readonly ProjectRequest[]): ProjectFile[] {
    const source = this.#open();
    return requests.map(({ file, versionId, parts, names = [], as, beds, offset: [dx, dy] }) => {
      const other = versionId === source.versionId ? undefined : this.#settings.get(versionId);
      if (other === undefined && versionId !== source.versionId) {
        throw new Error(`the settings of version ${versionId} are not open`);
      }
      const own = parts.map((index) => source.plate.parts[index] as ProjectPart);
      // One object cannot have two names, as one that lies on the plate in two ways would.
      const isTwice = own.some(({ object }, index) =>
        own.some((each, at) => each.object === object && names[at] !== names[index]),
      );
      const asked = {
        parts: own,
        names,
        // The slicer moves whole objects when a person chooses a printer with another bed.
        as: other?.isBare || isTwice ? 'copies' : as,
        beds: beds.map(({ name, placements }) => ({
          name,
          placements: placements.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
        })),
      };
      if (other === undefined) {
        const { source: project, ...laid } = prepare(source.project, asked, null);
        const bytes = writeProject(project, source.plate, laid.parts, laid.beds);
        return { name: file, bytes: bytes as Uint8Array<ArrayBuffer> };
      }
      const same = new Map(asked.parts.map((part) => [part, samePart(part, other.plates)]));
      const { source: project, ...laid } = prepare(source.project, asked, {
        project: other.project,
        isBare: other.isBare,
        sameAs: (part) => same.get(part) ?? null,
      });
      const plate = plateWithAll([...same.values()], other.plates);
      const bytes = writeProject(
        plate === undefined
          ? project
          : withPausesOf(project, source.plate, { project: other.project, plate }),
        source.plate,
        laid.parts,
        laid.beds,
        other.project,
      );
      return { name: file, bytes: bytes as Uint8Array<ArrayBuffer> };
    });
  }

  #open() {
    if (this.#source === null) throw new Error('the source project is not open');
    return this.#source;
  }
}

/** The plate that has every one of the parts in the same shape. */
const plateWithAll = (same: ReadonlyArray<SamePart | null>, plates: readonly ProjectPlate[]) =>
  plates.find((plate) =>
    same.every((each) => each?.shape === true && plate.parts.includes(each.part)),
  );

function roomOf(outline: Outline, settings: Settings, part: ProjectPart): PartRoom {
  const brim = brimOf(settings, part);
  return {
    footprint: grow(outline, brim ?? 0),
    automaticBrim: brim === null,
    filaments: part.filaments,
  };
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
