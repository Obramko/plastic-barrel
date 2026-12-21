import { type TextModel, TextModelError, type TextPrompt } from '../ai/text-model.ts';
import { parseHex } from './colour.ts';
import type { AiColourPick } from './colour-suggestions.ts';
import type { NamedColour } from './model.ts';
import type { SpoolmanFilament } from './spoolman.ts';

/** Filaments per request (colour suggestions spec, "What the AI is asked"). */
export const COLOUR_BATCH_SIZE = 40;
/** Requests to one connection at a time. */
export const COLOUR_BATCHES_AT_ONCE = 4;
/** One limit for the whole AI part of a suggestion. */
export const AI_LIMIT_MS = 60_000;

const SYSTEM = `You help a 3D-printing farm give the filaments in its inventory the farm's own named colours.

Rules:
- Pick the one named colour a person would call the filament's colour. Use the filament name first (it may be in another language than the colour names), then its hex value.
- A named colour's other names are words that mean exactly that colour.
- The colour is the hue. Finishes such as matte, silk, pastel, glitter or glow do not change it.
- A filament of several colours gets a named colour only when one is that same combination. Otherwise give it a new colour.
- A new colour for a filament of several colours names every one of its colours, in order, as one word per colour joined by hyphens: black, blue and purple is Black-blue-purple. A name that leaves a colour out is wrong.
- A transparent filament gets a named colour only if one means transparent.
- When no named colour fits but the filament clearly has a colour of its own, give a new colour: a short name in the language of the farm's colour names, and its hex.
- A wrong colour is worse than none. When unsure, answer null.

Answer with JSON only, no other text.`;

function colourLine(colour: NamedColour): string {
  const also = colour.otherNames.length === 0 ? '' : ` (also: ${colour.otherNames.join(', ')})`;
  return `- ${colour.name}${also}, ${colour.hex ?? 'no hex'}`;
}

function filamentLine(filament: SpoolmanFilament, number: number): string {
  const parts = [
    String(number),
    filament.vendor ?? 'unknown maker',
    filament.name,
    filament.material,
  ];
  if (filament.multiColourHexes !== null && filament.multiColourHexes.length > 0) {
    parts.push(
      `several colours (${filament.multiColourKind ?? 'coaxial'}): ${filament.multiColourHexes.join(', ')}`,
    );
  } else if (filament.colourHex !== null) {
    parts.push(filament.colourHex);
  } else if (filament.translucentHex !== undefined && filament.translucentHex !== null) {
    parts.push(`${filament.translucentHex}, transparent`);
  } else {
    parts.push('no hex');
  }
  return parts.join(' | ');
}

/**
 * The request for one batch of filaments. Filaments go by their number in the batch only; the
 * answer's numbers map back through `filamentIds`. Comments, spools and people are never sent.
 */
export function colourPrompt(
  colours: readonly NamedColour[],
  filaments: readonly SpoolmanFilament[],
): { prompt: TextPrompt; filamentIds: string[] } {
  const user = `Named colours (name, other names, display hex):
${colours.length === 0 ? '(none yet)' : colours.map(colourLine).join('\n')}

Filaments (number | maker | name | material | colour):
${filaments.map((filament, i) => filamentLine(filament, i + 1)).join('\n')}

Answer in this shape, with every number above exactly once:
{"links":[{"id":"1","colour":"<a named colour exactly as written above>","new":false},{"id":"2","colour":"<a new colour name>","new":true,"hex":"#rrggbb"},{"id":"3","colour":null}]}`;
  return {
    prompt: { system: SYSTEM, user },
    filamentIds: filaments.map((filament) => filament.id),
  };
}

function badAnswer(reason: string): TextModelError {
  return new TextModelError('bad_answer', `The model's answer is not usable: ${reason}`);
}

/**
 * The picks in a model's answer to `colourPrompt`. Tolerates a reasoning block, code fences and
 * prose around the JSON; numbers the batch lacks and null colours are dropped.
 */
export function parseColourAnswer(text: string, filamentIds: readonly string[]): AiColourPick[] {
  const visible = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = visible.indexOf('{');
  const end = visible.lastIndexOf('}');
  if (start < 0 || end < start) throw badAnswer('no JSON');
  let data: unknown;
  try {
    data = JSON.parse(visible.slice(start, end + 1));
  } catch {
    throw badAnswer('broken JSON');
  }
  const links =
    typeof data === 'object' && data !== null ? (data as { links?: unknown }).links : undefined;
  if (!Array.isArray(links)) throw badAnswer('no list of links');
  const picks: AiColourPick[] = [];
  for (const link of links) {
    if (typeof link !== 'object' || link === null) continue;
    const entry = link as {
      id?: unknown;
      colour?: unknown;
      color?: unknown;
      new?: unknown;
      hex?: unknown;
    };
    const number = Number(entry.id);
    const filamentId = Number.isInteger(number) ? filamentIds[number - 1] : undefined;
    const colour = entry.colour ?? entry.color;
    if (filamentId === undefined || typeof colour !== 'string' || colour.trim() === '') continue;
    picks.push({
      filamentId,
      colour: colour.trim(),
      newHex: typeof entry.hex === 'string' ? parseHex(entry.hex) : null,
      isNew: entry.new === true,
    });
  }
  return picks;
}

/**
 * Asks the model for colours in batches, a few at a time. The first failure aborts the other
 * requests and is thrown; nothing is retried.
 */
export async function askForColours(
  model: TextModel,
  colours: readonly NamedColour[],
  filaments: readonly SpoolmanFilament[],
  signal: AbortSignal,
): Promise<AiColourPick[]> {
  const batches: SpoolmanFilament[][] = [];
  for (let i = 0; i < filaments.length; i += COLOUR_BATCH_SIZE) {
    batches.push(filaments.slice(i, i + COLOUR_BATCH_SIZE));
  }
  const stop = new AbortController();
  const onAbort = () => stop.abort(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  const results: AiColourPick[][] = [];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < batches.length && !stop.signal.aborted) {
      const index = next;
      next += 1;
      const { prompt, filamentIds } = colourPrompt(colours, batches[index] ?? []);
      const text = await model.complete(prompt, { json: true, signal: stop.signal });
      results[index] = parseColourAnswer(text, filamentIds);
    }
  }
  try {
    const workers = Array.from({ length: Math.min(COLOUR_BATCHES_AT_ONCE, batches.length) }, () =>
      worker().catch((error: unknown) => {
        stop.abort(error);
        throw error;
      }),
    );
    await Promise.all(workers);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  return results.flat();
}
