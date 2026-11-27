import type { BedGeometry } from './bed.ts';

/** How a printer lays down material: from a filament spool (FFF) or from pellets (FGF). */
export type PrinterTechnology = 'fff' | 'fgf';

/** Where a source's data comes from right now, for attribution and for later updates (ADR 0012). */
export interface CatalogRelease {
  /** The source's own name, as attribution shows it, such as "OrcaSlicer". */
  name: string;
  /** The release, such as `v2.4.2`, or a label such as "local folder". */
  label: string;
  /** The commit the release points to, when the source has one. */
  commit: string | null;
  /** Where people can see the data of this release. */
  url: string | null;
  /** The licence of the data, such as `AGPL-3.0`, when known. */
  license: string | null;
}

/**
 * How a printer with two independent heads (IDEX) prints with a profile (IDEX spec 3.2): one head at
 * a time, both heads printing the same moves, or the second head mirroring the first.
 */
export type ProfileMode = 'single' | 'copy' | 'mirror';

/** Where an imported model or profile came from, so a later import can tell what changed. */
export type CatalogRef = Record<string, string | null>;

export interface CatalogVendor {
  /** Stable within the source. */
  id: string;
  name: string;
  /** Names of the vendor's models, for a search across vendors before their models are read. */
  models: string[];
}

/** A model as a picker lists it, before its presets are read. */
export interface CatalogModel {
  /** Stable within the source across releases. */
  key: string;
  vendor: string;
  name: string;
  technology: PrinterTechnology;
  /** The nozzle variants the model comes with, such as `0.4` or `0.8HF`. */
  variants: string[];
  hasImage: boolean;
}

/** A model with its bed, read from the presets of its default variant. */
export interface ResolvedCatalogModel extends CatalogModel {
  bed: BedGeometry;
  ref: CatalogRef;
}

/** One nozzle variant of a model, as a printer profile (spec 3.2b). */
export interface CatalogProfile {
  key: string;
  name: string;
  variant: string;
  /** One per extruder. */
  nozzleDiameters: number[];
  nozzleType: string | null;
  gcodeFlavor: string | null;
  bed: BedGeometry;
  /** The thumbnails the preset asks for, in Orca's form such as `380x380/COLPIC,210x210/COLPIC`. */
  thumbnails?: string | null;
  /** Left out: single. A copy or mirror profile has the strip it prints in as its bed. */
  mode?: ProfileMode;
  ref: CatalogRef;
}

export interface CatalogResolution {
  model: ResolvedCatalogModel;
  profiles: CatalogProfile[];
  /** Variants that were asked for but could not be read, with the reason in English. */
  failed: Array<{ variant: string; reason: string }>;
}

export interface CatalogImage {
  bytes: Uint8Array;
  mediaType: string;
}

/**
 * A printer database the manager can import models and profiles from (spec 4.12, ADR 0012). Every
 * call reads the source's current release. Implementations raise the errors below, so the server can
 * explain a failure the same way for every source.
 */
export interface CatalogSource {
  /** Stable, used in URLs and stored with every imported row, such as `orca`. */
  readonly id: string;
  release(): Promise<CatalogRelease>;
  vendors(): Promise<CatalogVendor[]>;
  /** Throws `CatalogNotFoundError` for an unknown vendor. */
  models(vendorId: string): Promise<CatalogModel[]>;
  /** Throws `CatalogNotFoundError` for an unknown model. Unknown variants land in `failed`. */
  resolve(modelKey: string, variants: readonly string[]): Promise<CatalogResolution>;
  /** The model's picture, or null when it has none. */
  image(modelKey: string): Promise<CatalogImage | null>;
}

/** The source refused to answer more requests for now. */
export class CatalogRateLimitError extends Error {
  /** When the source says it will answer again, or null when it did not say. */
  readonly retryAt: Date | null;
  /** Whether the refused requests carried a token. */
  readonly tokenUsed: boolean;

  constructor(retryAt: Date | null, tokenUsed: boolean) {
    super(
      `The catalog source limited the requests${retryAt === null ? '' : ` until ${retryAt.toISOString()}`}`,
    );
    this.name = 'CatalogRateLimitError';
    this.retryAt = retryAt;
    this.tokenUsed = tokenUsed;
  }
}

/** The source refused the token it was given. */
export class CatalogTokenError extends Error {
  constructor() {
    super('The catalog source refused the token');
    this.name = 'CatalogTokenError';
  }
}

/** The source could not be reached or answered something unreadable. */
export class CatalogUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CatalogUnavailableError';
  }
}

/** The source has no such vendor or model. */
export class CatalogNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogNotFoundError';
  }
}
