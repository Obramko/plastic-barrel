/** Why storing or reading a file failed in a way the caller can tell the user about. */
export type FileErrorCode =
  | 'file_too_large'
  | 'file_type_not_allowed'
  | 'storage_full'
  | 'file_missing'
  | 'file_damaged';

/**
 * A failure of the file storage that has a meaning outside it. Callers map `code` to their own
 * answer (an HTTP status, say); `details` carries numbers and names for the message, such as the
 * limit that was exceeded.
 */
export class FileStorageError extends Error {
  readonly code: FileErrorCode;
  readonly details: Record<string, number | string>;

  constructor(code: FileErrorCode, message: string, details: Record<string, number | string> = {}) {
    super(message);
    this.name = 'FileStorageError';
    this.code = code;
    this.details = details;
  }
}
