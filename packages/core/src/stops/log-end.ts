/** The most a question about a stop carries of the printer's log. */
const LINES_MAX = 80;
const CHARS_MAX = 7000;
/** One line of statistics of a large printer runs to thousands of characters. */
const LINE_CHARS_MAX = 600;
/** Read of one line before it is cleaned, so that no line takes long. */
const LINE_READ_MAX = 2000;
/** Lines kept after the stop: the error a failed start logs, and what a stop adds to its message. */
const AFTER_STOP = 40;
const STATS_KEPT = 3;

const CONFIG_START = /^=+ Config file =+$/;
const CONFIG_END = /^={20,}$/;
const KLIPPER_START = /^(?:Starting Klippy|Restarting printer|Start printer at )/;
const STOP =
  /^(?:Transition to shutdown state: |Config error$|Protocol error$|MCU error during connect$|Unhandled exception during connect$)/;
const STATS = /^Stats \d/;
/** What Klipper dumps at a stop: requests, serial messages, commands and moves. */
const DUMPED =
  /^(?:Dumping |Sent \d|Receive: |Received \d|Read \d|webhooks|clocksync state|Virtual sdcard \(|Upcoming \(|(?:move|queue_step) \d+:)/;

/** Drops each configuration Klipper logged, also one whose start or end is outside the text. */
function withoutConfig(lines: readonly string[]): string[] {
  let kept: string[] = [];
  let inside = false;
  let seen = false;
  for (const line of lines) {
    if (CONFIG_START.test(line)) {
      inside = true;
      seen = true;
    } else if (CONFIG_END.test(line)) {
      if (!seen) kept = [];
      inside = false;
      seen = true;
    } else if (!inside) kept.push(line);
  }
  return kept;
}

/** The lines that lead to the last stop; the last lines when Klipper did not stop. */
function aroundStop(lines: readonly string[]): string[] {
  const stop = lines.findLastIndex((line) => STOP.test(line));
  if (stop === -1) return lines.filter((line) => !KLIPPER_START.test(line));
  const from = lines.slice(0, stop).findLastIndex((line) => KLIPPER_START.test(line)) + 1;
  const next = lines.findIndex((line, i) => i > stop && KLIPPER_START.test(line));
  const after = lines.slice(stop + 1, next === -1 ? undefined : next);
  return [
    ...lines.slice(from, stop + 1),
    ...after.filter((line) => !STATS.test(line)).slice(0, AFTER_STOP),
  ];
}

/** Whether Klipper logged a stop in this part of `klippy.log`. */
export function holdsStop(text: string): boolean {
  return text.split(/\r?\n/).some((line) => STOP.test(line));
}

function withFewStats(lines: readonly string[]): string[] {
  let left = STATS_KEPT;
  return lines
    .toReversed()
    .filter((line) => !STATS.test(line) || left-- > 0)
    .toReversed();
}

const isIpv6 = (text: string) => text.includes('::') || text.split(':').length === 8;

/** Placeholders for what names a machine, a person, a place on a disk, a file or a secret. */
const PRIVATE: readonly (readonly [RegExp, string | ((found: string) => string)])[] = [
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi, '[address]'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  [/(?<![\w:])(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}(?![\w:])/gi, '[address]'],
  [/(?<![\w:])::ffff:\d{1,3}(?:\.\d{1,3}){3}(?![\w.]*\w)/gi, '[address]'],
  [
    /(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:%\w+)?(?![\w:])/gi,
    (found) => (isIpv6(found) ? '[address]' : found),
  ],
  [/(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?![\w.]*\w)/g, '[address]'],
  [
    /\b[\w-]+(?:\.[\w-]+)*\.(?:local|lan|home|internal|com|net|org|io|dev|cloud)\b(?::\d+)?/gi,
    '[address]',
  ],
  // The name may have spaces, so all of the text up to a quote or a colon goes with it.
  [/[^\s'"=:](?:[^'"=:]|\b'\b)*\.(?:gcode|bgcode|gco|3mf|stl)\b/gi, '[file]'],
  [/[^\s'"=:](?:[^'"=:]|\b'\b)*\w{2}\.g\b/gi, '[file]'],
  [/(?<![\w.\]])~?(?:\/(?:[\w.@:+-]|\[hidden\])+){2,}\/?/g, '[path]'],
  [/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [key]'],
  [
    /((?:api[_-]?key|token|passw(?:or)?d|secret)\w*['"]?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
    '$1[key]',
  ],
  [/(?<![\w-])(?=[\w-]*\d)[\w-]{32,}(?![\w-])/g, '[key]'],
];

function patternsOf(names: readonly string[]): RegExp[] {
  return names
    .map((name) => name.trim())
    .filter((name) => name !== '')
    .sort((a, b) => b.length - a.length)
    .map((name) => {
      const text = name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
      return new RegExp(`(?<![\\p{L}\\p{N}_])${text}(?![\\p{L}\\p{N}_])`, 'giu');
    });
}

function withoutPrivate(line: string, names: readonly RegExp[]): string {
  let clean = line;
  for (const name of names) clean = clean.replace(name, '[hidden]');
  for (const [pattern, placeholder] of PRIVATE) {
    clean =
      typeof placeholder === 'string'
        ? clean.replace(pattern, placeholder)
        : clean.replace(pattern, placeholder);
  }
  return clean;
}

/**
 * One line a printer wrote, without addresses, paths, file names, keys and the `hide` names; it is
 * cut when it is very long.
 */
export function hidePrivate(line: string, hide: readonly string[]): string {
  return withoutPrivate(line.slice(0, LINE_READ_MAX), patternsOf(hide));
}

/**
 * The end of `klippy.log` as a question to an AI may carry it: the lines that lead to the last stop,
 * without the configuration, the dumps of requests and commands, addresses, paths, file names and
 * keys (explain printer stops spec, "The end of klippy.log"). `hide` names more to take out, such as
 * the printer's host and its files. Text a macro wrote may remain. Null when nothing is left.
 */
export function cleanLogEnd(text: string, hide: readonly string[]): string | null {
  const names = patternsOf(hide);
  const lines = withoutConfig(text.split(/\r?\n/)).filter(
    (line) => line.trim() !== '' && !DUMPED.test(line),
  );
  const kept: string[] = [];
  let left = CHARS_MAX;
  for (const line of withFewStats(aroundStop(lines)).slice(-LINES_MAX).toReversed()) {
    const clean = withoutPrivate(line.slice(0, LINE_READ_MAX), names)
      .slice(0, LINE_CHARS_MAX)
      .trimEnd();
    left -= clean.length + 1;
    if (left < 0) break;
    kept.unshift(clean);
  }
  return kept.length === 0 ? null : kept.join('\n');
}
