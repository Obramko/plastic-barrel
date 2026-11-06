/** Why a printer did not take a file. */
export type PrinterUploadProblem = 'in_use' | 'checksum' | 'unavailable';

/** A printer refused an upload or could not be reached for it. */
export class PrinterUploadError extends Error {
  readonly code: PrinterUploadProblem;

  constructor(code: PrinterUploadProblem, message: string) {
    super(message);
    this.name = 'PrinterUploadError';
    this.code = code;
  }
}
