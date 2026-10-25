/**
 * Scrubs recorded Moonraker traffic before it becomes a test fixture: every known private string is
 * replaced, IPv4 addresses are masked with a documentation address, and credential fields are dropped.
 */
const CREDENTIAL_FIELDS = new Set([
  'api_key',
  'access_token',
  'refresh_token',
  'token',
  'password',
]);
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

function dropCredentials(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropCredentials);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !CREDENTIAL_FIELDS.has(key))
        .map(([key, inner]) => [key, dropCredentials(inner)]),
    );
  }
  return value;
}

export function scrubRecording(lines: string[], replacements: Map<string, string>): string[] {
  return lines.map((line) => {
    let text = line;
    for (const [from, to] of replacements) text = text.split(from).join(to);
    text = text.replace(IPV4, '203.0.113.1');
    try {
      return JSON.stringify(dropCredentials(JSON.parse(text)));
    } catch {
      return text;
    }
  });
}

type Status = Record<string, Record<string, unknown>>;

/** Free-text fields Klipper fills from files, macros or the console; none of them may reach a fixture. */
const TEXT_FIELDS: Record<string, unknown> = { message: '', state_message: '' };

/**
 * Turns a raw recording into a replayable fixture: only subscription results, status updates and
 * Klippy notifications survive. File names become `cat-file-N.gcode` and free-text fields are
 * blanked, so nothing private from the printer can leak through.
 */
export function fixtureFromRecording(lines: string[]): string[] {
  const fileNames = new Map<string, string>();
  const sanitize = (status: Status): Status => {
    const result: Status = {};
    for (const [object, fields] of Object.entries(status)) {
      result[object] = Object.fromEntries(
        Object.entries(fields).map(([field, value]) => {
          if (field === 'filename' && typeof value === 'string') {
            if (value === '') return [field, value];
            if (!fileNames.has(value)) fileNames.set(value, `cat-file-${fileNames.size + 1}.gcode`);
            return [field, fileNames.get(value)];
          }
          if (object === 'display_status' && field === 'message') return [field, null];
          if (field in TEXT_FIELDS && typeof value === 'string') return [field, TEXT_FIELDS[field]];
          return [field, value];
        }),
      );
    }
    return result;
  };

  const fixture: string[] = [];
  for (const line of lines) {
    let message: { method?: unknown; params?: unknown; result?: { status?: unknown } };
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (message.method === 'notify_status_update' && Array.isArray(message.params)) {
      fixture.push(
        JSON.stringify({ type: 'update', status: sanitize(message.params[0] as Status) }),
      );
    } else if (typeof message.method === 'string' && message.method.startsWith('notify_klippy_')) {
      fixture.push(JSON.stringify({ type: 'notify', method: message.method }));
    } else if (typeof message.result?.status === 'object' && message.result.status !== null) {
      const status = message.result.status as Status;
      // Skip the one-off configfile query: it is the whole printer configuration.
      if (!('configfile' in status))
        fixture.push(JSON.stringify({ type: 'status', status: sanitize(status) }));
    }
  }
  return fixture;
}
