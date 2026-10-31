/** Where a kind of file is kept unless an operator chose otherwise. */
export type BackendName = 'disk' | 'database';

/**
 * One kind of file the storage accepts: how big it may be and how its bytes prove what it is. A
 * declared content type is never trusted; `detect` reads the signature instead.
 */
export interface FileKind {
  readonly name: string;
  /** The largest file of this kind, in bytes. */
  readonly maxBytes: number;
  /** How many leading bytes `detect` needs. */
  readonly headBytes: number;
  /**
   * What the file is, judged from its first `headBytes` bytes (fewer only when the whole file is
   * shorter). Returns the media type, or null to refuse the file.
   */
  detect(head: Uint8Array): string | null;
  readonly defaultBackend: BackendName;
}
