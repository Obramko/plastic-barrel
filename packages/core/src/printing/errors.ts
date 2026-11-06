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

/** The printer definitely did not take a start: nothing runs. */
export class StartRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StartRefused';
  }
}

/** A start was sent and its outcome is not known: the printer may be printing (spec 5.7). */
export class StartUnclear extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StartUnclear';
  }
}
