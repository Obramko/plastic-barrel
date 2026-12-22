const KEY = 'pb.console.sent';
const KEPT = 50;

/** The commands sent from this browser, the newest last; storage may be off, then none. */
export function sentCommands(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((line) => typeof line === 'string') : [];
  } catch {
    return [];
  }
}

/** Adds a command as the newest and forgets its earlier place, so each shows once. */
export function rememberCommand(sent: readonly string[], line: string): string[] {
  const next = [...sent.filter((other) => other !== line), line].slice(-KEPT);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // The list then lasts until the page closes.
  }
  return next;
}
