import { listInAnswer } from '../ai/json-answer.ts';
import { inRussian, NO_RUSSIAN_RULE } from '../ai/no-russian.ts';
import type { TextModel, TextPrompt } from '../ai/text-model.ts';
import type { Language } from '../settings.ts';
import { parseHex } from './colour.ts';
import type { AiColourPick } from './colour-suggestions.ts';
import type { AiEffectPick } from './effect-suggestions.ts';
import { effectName, effectWords, type FilamentEffect } from './effects.ts';
import type { NamedColour } from './model.ts';
import type { SpoolmanFilament } from './spoolman.ts';

/** Filaments per request (colour suggestions spec, "What the AI is asked"). */
export const COLOUR_BATCH_SIZE = 40;
/** Requests to one connection at a time. */
export const COLOUR_BATCHES_AT_ONCE = 4;
/** One limit for the whole AI part of a suggestion. */
export const AI_LIMIT_MS = 60_000;

const SYSTEM = `You help a 3D-printing farm give the filaments in its inventory the farm's own named colours and effects.

Rules for colours:
- Pick the one named colour a person would call the filament's colour. Use the filament name first (it may be in another language than the colour names), then its hex value.
- A named colour's other names are words that mean exactly that colour.
- The colour is the hue. Finishes such as matte, silk, pastel, glitter or glow do not change it.
- A filament of several colours gets a named colour only when one is that same combination. Otherwise give it a new colour.
- A new colour for a filament of several colours names every one of its colours, in order, as one word per colour joined by hyphens: black, blue and purple is Black-blue-purple. A name that leaves a colour out is wrong.
- A transparent filament gets a named colour only if one means transparent.
- When no named colour fits but the filament clearly has a colour of its own, give a new colour: a short name in the language of the farm's colour names, and its hex.
- A wrong colour is worse than none. When unsure, answer null.
- When a filament's colour is known, answer null for its colour and name only its effect.

Rules for effects:
- An effect is what a filament has besides its colour: how its surface looks, shines or changes. Most filaments have none; answer null for them.
- Give the one effect that the filament's name or the maker's product line says it has. When they say two, give the one named first. Do not guess it from the hex value.
- An effect's other names are words that mean exactly that effect.
- These are no effects: pastel, glossy, ordinary, several colours in one filament, a filler or a material such as carbon fibre, and series names such as Hyper or Basic.
- When no listed effect fits but the filament clearly has one, give a new effect: a short name in the language of the listed effects.
- A wrong effect is worse than none. When unsure, answer null.

${NO_RUSSIAN_RULE} This holds for every new name, also when the filament's own name is Russian.

Answer with JSON only, no other text.`;

/** A new name in Russian is no name; one the farm has already is the farm's own word. */
const usable = (name: unknown, isNew: boolean): name is string =>
  typeof name === 'string' && name.trim() !== '' && !(isNew && inRussian(name));

function colourLine(colour: NamedColour): string {
  const also = colour.otherNames.length === 0 ? '' : ` (also: ${colour.otherNames.join(', ')})`;
  return `- ${colour.name}${also}, ${colour.hex ?? 'no hex'}`;
}

function effectLine(effect: FilamentEffect, language: Language): string {
  const name = effectName(effect, language);
  const also = effectWords(effect).filter((word) => word !== name);
  return `- ${name}${also.length === 0 ? '' : ` (also: ${also.join(', ')})`}`;
}

function filamentLine(filament: SpoolmanFilament, number: number, known?: string): string {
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
  if (known !== undefined) parts.push(`colour known: ${known}, name only the effect`);
  return parts.join(' | ');
}

/** What a model is asked: which colours and effects these filaments have. */
export interface ColourQuestion {
  colours: readonly NamedColour[];
  effects: readonly FilamentEffect[];
  filaments: readonly SpoolmanFilament[];
  /** The colour name of each filament that has one; only its effect is asked. */
  knownColours: ReadonlyMap<string, string>;
  /** The language effects are named in. */
  language: Language;
}

/** What a model named. */
export interface ColourAnswer {
  colours: AiColourPick[];
  effects: AiEffectPick[];
}

/**
 * The request for one batch of filaments. Filaments go by their number in the batch only; the
 * answer's numbers map back through `filamentIds`. Comments, spools and people are never sent.
 */
export function colourPrompt({
  colours,
  effects,
  filaments,
  knownColours,
  language,
}: ColourQuestion): { prompt: TextPrompt; filamentIds: string[] } {
  const user = `Named colours (name, other names, display hex):
${colours.length === 0 ? '(none yet)' : colours.map(colourLine).join('\n')}

Effects (name, other names):
${effects.length === 0 ? '(none yet)' : effects.map((effect) => effectLine(effect, language)).join('\n')}

Filaments (number | maker | name | material | colour):
${filaments.map((filament, i) => filamentLine(filament, i + 1, knownColours.get(filament.id))).join('\n')}

Answer in this shape, with every number above exactly once:
{"links":[{"id":"1","colour":"<a named colour exactly as written above>","new":false,"effect":null},{"id":"2","colour":"<a new colour name>","new":true,"hex":"#rrggbb","effect":"<an effect exactly as written above>","newEffect":false},{"id":"3","colour":null,"effect":"<a new effect name>","newEffect":true}]}`;
  return {
    prompt: { system: SYSTEM, user },
    filamentIds: filaments.map((filament) => filament.id),
  };
}

/**
 * The picks in a model's answer to `colourPrompt`. Tolerates a reasoning block, code fences and
 * prose around the JSON; numbers the batch lacks, null colours and null effects are dropped.
 */
export function parseColourAnswer(text: string, filamentIds: readonly string[]): ColourAnswer {
  const links = listInAnswer(text, 'links');
  const answer: ColourAnswer = { colours: [], effects: [] };
  for (const link of links) {
    if (typeof link !== 'object' || link === null) continue;
    const entry = link as {
      id?: unknown;
      colour?: unknown;
      color?: unknown;
      new?: unknown;
      hex?: unknown;
      effect?: unknown;
      newEffect?: unknown;
    };
    const number = Number(entry.id);
    const filamentId = Number.isInteger(number) ? filamentIds[number - 1] : undefined;
    if (filamentId === undefined) continue;
    const colour = entry.colour ?? entry.color;
    if (usable(colour, entry.new === true)) {
      answer.colours.push({
        filamentId,
        colour: colour.trim(),
        newHex: typeof entry.hex === 'string' ? parseHex(entry.hex) : null,
        isNew: entry.new === true,
      });
    }
    if (usable(entry.effect, entry.newEffect === true)) {
      answer.effects.push({
        filamentId,
        effect: entry.effect.trim(),
        isNew: entry.newEffect === true,
      });
    }
  }
  return answer;
}

function batchesOf(filaments: readonly SpoolmanFilament[]): SpoolmanFilament[][] {
  const batches: SpoolmanFilament[][] = [];
  for (let i = 0; i < filaments.length; i += COLOUR_BATCH_SIZE) {
    batches.push(filaments.slice(i, i + COLOUR_BATCH_SIZE));
  }
  return batches;
}

/** Runs `work` on every item, a few at a time; the first failure is thrown. */
async function eachAtOnce<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  const worker = async () => {
    for (const item of queue) await work(item);
  };
  await Promise.all(Array.from({ length: Math.min(COLOUR_BATCHES_AT_ONCE, items.length) }, worker));
}

/**
 * Asks the model in batches, a few at a time, and retries nothing. Filaments without a colour name
 * go first: the first failure among them aborts the other requests and is thrown. A failure about
 * the rest costs only its own answers, and `unchecked` counts its filaments; it is thrown only when
 * the model answered nothing at all.
 */
export async function askForColours(
  model: TextModel,
  question: ColourQuestion,
  signal: AbortSignal,
): Promise<ColourAnswer & { unchecked: number }> {
  const { filaments, knownColours } = question;
  const answers: ColourAnswer[] = [];
  const ask = async (batch: SpoolmanFilament[], until: AbortSignal) => {
    const { prompt, filamentIds } = colourPrompt({ ...question, filaments: batch });
    const text = await model.complete(prompt, { json: true, signal: until });
    answers.push(parseColourAnswer(text, filamentIds));
  };

  const failed = new AbortController();
  const until = AbortSignal.any([signal, failed.signal]);
  const uncoloured = filaments.filter((filament) => !knownColours.has(filament.id));
  await eachAtOnce(batchesOf(uncoloured), async (batch) => {
    try {
      until.throwIfAborted();
      await ask(batch, until);
    } catch (error) {
      failed.abort(error);
      throw error;
    }
  });

  let unchecked = 0;
  let firstError: unknown;
  const coloured = filaments.filter((filament) => knownColours.has(filament.id));
  await eachAtOnce(batchesOf(coloured), async (batch) => {
    try {
      signal.throwIfAborted();
      await ask(batch, signal);
    } catch (error) {
      firstError ??= error;
      unchecked += batch.length;
    }
  });
  if (answers.length === 0 && unchecked > 0) throw firstError;
  return {
    colours: answers.flatMap((answer) => answer.colours),
    effects: answers.flatMap((answer) => answer.effects),
    unchecked,
  };
}
