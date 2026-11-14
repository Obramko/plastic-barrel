/** The QR code's letters, as the server draws them: no 0, 1, I or O. */
const CODE = /^[A-HJ-NP-Z2-9]{10}$/;

/** Keeps `code` only when it looks like a kiosk's QR code. */
export function pairSearch(search: Record<string, unknown>): { code?: string } {
  return typeof search.code === 'string' && CODE.test(search.code) ? { code: search.code } : {};
}
