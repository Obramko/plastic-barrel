import type {
  BarePrinter,
  FarmBed,
  Opened,
  ProjectRequest,
  SearchEvent,
  SearchFor,
  SearchTask,
} from '@plastic-barrel/fill';

/** What a search is for, by references: the child holds the meshes and the settings. */
export interface ServerSearch {
  /** The version whose settings the bed prints with, or a `bareId`. */
  versionId: string;
  farmBed: FarmBed | null;
  /** `part` is an index into the different parts of the source plate. */
  items: Array<{ part: number; count: number }>;
  spacing: number;
}

export type ServerTask = ServerSearch & Omit<SearchTask, keyof SearchFor>;

/** What the server asks of the child; every message but `stop` is answered under its `id`. */
export type Ask = { id: number } & (
  | { kind: 'source'; versionId: string; path: string; plate: number }
  | { kind: 'settings'; versionId: string; path: string; plate: number | null }
  | { kind: 'bare'; printer: BarePrinter }
  | { kind: 'write'; request: ProjectRequest; path: string }
  | { kind: 'search'; task: ServerTask }
  | { kind: 'stop' }
);

/** What the child says. A search says `event` as often as it finds something. */
export type Tell = { id: number } & (
  | { value: unknown }
  | { error: string }
  | { event: SearchEvent }
);

/** The answer to `source`: how many different parts the plate has. */
export type SourceAnswer = Opened<{ parts: number }>;
export type SettingsAnswer = Opened<null>;
