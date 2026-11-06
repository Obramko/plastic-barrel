/** One report of how far a file got, with when it came, in milliseconds. */
export interface UploadReport {
  sentBytes: number;
  at: number;
}

const WINDOW_MS = 5000;

/** The speed and the time left from the reports of the last 5 s; null with fewer than two. */
export function uploadRate(
  reports: UploadReport[],
  totalBytes: number,
): { bytesPerS: number; leftS: number } | null {
  const last = reports.at(-1);
  if (last === undefined) return null;
  const recent = reports.filter((report) => last.at - report.at <= WINDOW_MS);
  const first = recent[0];
  if (first === undefined || recent.length < 2 || last.at === first.at) return null;
  const bytesPerS = ((last.sentBytes - first.sentBytes) * 1000) / (last.at - first.at);
  if (bytesPerS <= 0) return null;
  return { bytesPerS, leftS: (totalBytes - last.sentBytes) / bytesPerS };
}
