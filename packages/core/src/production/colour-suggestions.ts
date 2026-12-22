import { deltaE2000 } from './colour.ts';
import { combinationOf } from './filament-maps.ts';
import type { NamedColour } from './model.ts';
import type { SpoolmanFilament } from './spoolman.ts';

/** What made the farm suggest a colour for a filament (colour suggestions spec, "Signals"). */
export type SuggestionSignal =
  | { source: 'word'; colourId: string; word: string }
  | { source: 'hex'; colourId: string }
  | { source: 'ai'; colourId: string }
  /** The AI proposed a colour the farm does not have yet; `newColour` is its key. */
  | { source: 'ai'; newColour: string };

/** A colour an AI connection named for a filament, as its answer gives it. */
export interface AiColourPick {
  filamentId: string;
  /** The colour's name: an existing one, or the name of a new colour. */
  colour: string;
  /** The new colour's hex, `#rrggbb`; null when the AI gave none. */
  newHex: string | null;
  /** Whether the AI marked the colour as new. An unknown name not marked new is dropped. */
  isNew: boolean;
}

export interface ColourSuggestionRow {
  filamentId: string;
  suggestion: { colourId: string } | { newColour: string };
  /** Every signal for the filament, those that disagree with the suggestion included. */
  signals: SuggestionSignal[];
  /** Whether two signals name the suggested existing colour. A new colour is never ticked. */
  ticked: boolean;
  /** The named colours the filament may join under rule R21 of M2a, in the order given. */
  allowedColourIds: string[];
}

/** A colour the AI proposed, grouped by name without regard to case. */
export interface NewColourSuggestion {
  /** The name in lower case, trimmed; rows refer to the colour by it. */
  key: string;
  name: string;
  hex: string | null;
  /** The filaments the AI put in it. */
  filamentIds: string[];
}

export interface ColourSuggestions {
  rows: ColourSuggestionRow[];
  newColours: NewColourSuggestion[];
  /**
   * Filaments without a colour name that got no suggestion, in the order given, with the named
   * colours each may join, so a person can still pick one.
   */
  withoutSuggestion: { filamentId: string; allowedColourIds: string[] }[];
}

/** The largest CIEDE2000 distance that still counts as the same colour. */
export const HEX_SIGNAL_DISTANCE = 10;

/** On a tie of signal counts the word wins over the AI and the AI over the hex. */
const PRIORITY = { word: 3, ai: 2, hex: 1 } as const;

interface Candidate {
  colour: NamedColour;
  /** The combination of its filaments; null while it has none, so any filament may join. */
  combination: string | null;
  /** Its own hex and the hexes of its one-colour filaments. */
  hexes: string[];
  words: string[];
}

/** What a new colour's filaments look like: their combination and, for one colour, its hex. */
interface Look {
  combination: string;
  hex: string | null;
}

/**
 * Whether two filaments the AI gave one new name may share one new colour: the same colours in the
 * same order, and for one colour hexes within {@link HEX_SIGNAL_DISTANCE}. The same name on unlike
 * filaments stays two colours, so a person sees both and names them apart.
 */
function alike(a: Look, b: Look): boolean {
  if (a.combination !== b.combination) return false;
  if (a.combination !== 'single') return true;
  if (a.hex === null || b.hex === null) return a.hex === b.hex;
  return deltaE2000(a.hex, b.hex) <= HEX_SIGNAL_DISTANCE;
}

/** `key`, or `key~2`, `key~3` and so on when another new colour already has it. */
function freeKey(groups: Map<string, NewColourSuggestion>, key: string): string {
  if (!groups.has(key)) return key;
  let n = 2;
  while (groups.has(`${key}~${n}`)) n += 1;
  return `${key}~${n}`;
}

/**
 * Whether a new colour's name for a filament of several colours can name each of them: it has at
 * least as many words as the filament has colours, counting words between hyphens, spaces, slashes,
 * commas and plus signs and leaving out joining words such as "and" ("Чорно-синьо-фіолетовий",
 * "Black, blue and purple"). A name with fewer,
 * such as "Чорно-синій" for black, blue and purple, leaves a colour out, and a person would link
 * the wrong filaments to it; such a pick is dropped. A one-word name such as "Rainbow" is dropped
 * too: no name beats one that hides a colour.
 */
/** Words that join colour names without naming a colour. */
const JOINING_WORDS = new Set(['and', 'with', 'і', 'й', 'та', 'з']);

function namesEveryColour(name: string, filament: SpoolmanFilament): boolean {
  const words = name
    .split(/[\s\-‐-―/,+&]+/u)
    .filter((word) => word !== '' && !JOINING_WORDS.has(word.toLocaleLowerCase()));
  return words.length >= (filament.multiColourHexes?.length ?? 1);
}

function keyOf(word: string): string {
  return word.trim().toLocaleLowerCase();
}

/** Where `word` stands in the text as a whole word, without regard to case; -1 when it does not. */
export function wordAt(text: string, word: string): number {
  const escaped = word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (escaped === '') return -1;
  return text.search(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu'));
}

function distance(candidate: Candidate, hex: string): number {
  return Math.min(Infinity, ...candidate.hexes.map((other) => deltaE2000(hex, other)));
}

function candidatesOf(
  colours: readonly NamedColour[],
  filaments: ReadonlyMap<string, SpoolmanFilament>,
): Candidate[] {
  return colours.map((colour) => {
    const members = colour.filamentIds.flatMap((id) => filaments.get(id) ?? []);
    const first = members[0];
    return {
      colour,
      combination: first === undefined ? null : combinationOf(first),
      hexes: [
        colour.hex,
        ...members
          .filter((member) => combinationOf(member) === 'single')
          .map((member) => member.colourHex),
      ].filter((hex): hex is string => hex !== null),
      words: [colour.name, ...colour.otherNames],
    };
  });
}

function wordSignal(filament: SpoolmanFilament, allowed: Candidate[]): SuggestionSignal | null {
  const matches = allowed.flatMap((candidate) => {
    const word = candidate.words.find((entry) => wordAt(filament.name, entry) >= 0);
    return word === undefined ? [] : [{ candidate, word }];
  });
  const [only] = matches;
  if (only === undefined) return null;
  let chosen = only;
  if (matches.length > 1) {
    const hex = filament.colourHex;
    if (hex === null) return null;
    const measured = matches
      .map((match) => ({ match, distance: distance(match.candidate, hex) }))
      .filter((entry) => Number.isFinite(entry.distance))
      .sort((a, b) => a.distance - b.distance);
    const nearest = measured[0];
    if (nearest === undefined) return null;
    chosen = nearest.match;
  }
  return { source: 'word', colourId: chosen.candidate.colour.id, word: chosen.word };
}

function hexSignal(filament: SpoolmanFilament, allowed: Candidate[]): SuggestionSignal | null {
  const combination = combinationOf(filament);
  if (combination !== 'single') {
    const same = allowed.find((candidate) => candidate.combination === combination);
    return same === undefined ? null : { source: 'hex', colourId: same.colour.id };
  }
  const hex = filament.colourHex;
  if (hex === null) return null;
  let best: { candidate: Candidate; distance: number } | null = null;
  for (const candidate of allowed) {
    const measured = distance(candidate, hex);
    if (measured <= HEX_SIGNAL_DISTANCE && (best === null || measured < best.distance)) {
      best = { candidate, distance: measured };
    }
  }
  return best === null ? null : { source: 'hex', colourId: best.candidate.colour.id };
}

/** The existing colour with the most signals, a tie broken by the strongest source. */
function winnerOf(signals: SuggestionSignal[]): { colourId: string; count: number } | null {
  const scores = new Map<string, { count: number; priority: number }>();
  for (const signal of signals) {
    if (!('colourId' in signal)) continue;
    const score = scores.get(signal.colourId) ?? { count: 0, priority: 0 };
    score.count += 1;
    score.priority = Math.max(score.priority, PRIORITY[signal.source]);
    scores.set(signal.colourId, score);
  }
  let winner: { colourId: string; count: number; priority: number } | null = null;
  for (const [colourId, score] of scores) {
    if (
      winner === null ||
      score.count > winner.count ||
      (score.count === winner.count && score.priority > winner.priority)
    ) {
      winner = { colourId, ...score };
    }
  }
  return winner;
}

/**
 * Suggests a named colour for every Spoolman filament without one, from words in its name, its hex
 * and, when given, an AI connection's picks (colour suggestions spec, "How suggestions are made").
 * `filaments` is the farm's whole Spoolman list; filaments a named colour holds are skipped.
 */
export function suggestColours(input: {
  colours: readonly NamedColour[];
  filaments: ReadonlyMap<string, SpoolmanFilament>;
  ai: readonly AiColourPick[] | null;
}): ColourSuggestions {
  const candidates = candidatesOf(input.colours, input.filaments);
  const linked = new Set(input.colours.flatMap((colour) => colour.filamentIds));
  const unnamed = [...input.filaments.values()].filter((filament) => !linked.has(filament.id));
  const byWord = new Map<string, Candidate>();
  for (const candidate of candidates) {
    for (const word of candidate.words) byWord.set(keyOf(word), candidate);
  }
  const allowedOf = (filament: SpoolmanFilament) => {
    const combination = combinationOf(filament);
    return candidates.filter(
      (candidate) => candidate.combination === null || candidate.combination === combination,
    );
  };

  const aiSignals = new Map<string, SuggestionSignal>();
  const newColours = new Map<string, NewColourSuggestion>();
  /** What the first filament of each new colour looks like, to keep unlike ones apart. */
  const looks = new Map<string, Look>();
  const groupFor = (groups: Map<string, NewColourSuggestion>, key: string, look: Look) =>
    [...groups.values()].find((group) => {
      const first = looks.get(group.key);
      return keyOf(group.name) === key && first !== undefined && alike(first, look);
    });
  const unnamedIds = new Set(unnamed.map((filament) => filament.id));
  for (const pick of input.ai ?? []) {
    const filament = input.filaments.get(pick.filamentId);
    if (filament === undefined || !unnamedIds.has(filament.id)) continue;
    const key = keyOf(pick.colour);
    if (key === '') continue;
    const existing = byWord.get(key);
    if (existing !== undefined) {
      if (allowedOf(filament).includes(existing)) {
        aiSignals.set(filament.id, { source: 'ai', colourId: existing.colour.id });
      }
      continue;
    }
    if (!pick.isNew) continue;
    const combination = combinationOf(filament);
    if (combination !== 'single' && !namesEveryColour(pick.colour, filament)) continue;
    // A colour of several colours takes its combination from its filaments; one hex would only
    // mislead (owner's decision, colour suggestions spec "Several colours").
    const hex = combination === 'single' ? pick.newHex : null;
    const look = { combination, hex: filament.colourHex ?? pick.newHex };
    const group = groupFor(newColours, key, look) ?? {
      key: freeKey(newColours, key),
      name: pick.colour.trim(),
      hex,
      filamentIds: [],
    };
    group.filamentIds.push(filament.id);
    newColours.set(group.key, group);
    looks.set(group.key, looks.get(group.key) ?? look);
    aiSignals.set(filament.id, { source: 'ai', newColour: group.key });
  }

  const rows: ColourSuggestionRow[] = [];
  const withoutSuggestion: ColourSuggestions['withoutSuggestion'] = [];
  for (const filament of unnamed) {
    const allowed = allowedOf(filament);
    const signals = [
      wordSignal(filament, allowed),
      aiSignals.get(filament.id) ?? null,
      hexSignal(filament, allowed),
    ].filter((signal): signal is SuggestionSignal => signal !== null);
    const allowedColourIds = allowed.map((candidate) => candidate.colour.id);
    const winner = winnerOf(signals);
    const ai = aiSignals.get(filament.id);
    if (winner !== null) {
      rows.push({
        filamentId: filament.id,
        suggestion: { colourId: winner.colourId },
        signals,
        ticked: winner.count >= 2,
        allowedColourIds,
      });
    } else if (ai !== undefined && 'newColour' in ai) {
      rows.push({
        filamentId: filament.id,
        suggestion: { newColour: ai.newColour },
        signals,
        ticked: false,
        allowedColourIds,
      });
    } else {
      withoutSuggestion.push({ filamentId: filament.id, allowedColourIds });
    }
  }
  return {
    rows,
    newColours: [...newColours.values()],
    withoutSuggestion,
  };
}
