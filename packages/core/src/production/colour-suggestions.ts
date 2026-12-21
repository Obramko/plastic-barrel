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

function keyOf(word: string): string {
  return word.trim().toLocaleLowerCase();
}

function wordIn(text: string, word: string): boolean {
  const escaped = word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (escaped === '') return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(text);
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
    const word = candidate.words.find((entry) => wordIn(filament.name, entry));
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
    // A colour of several colours takes its combination from its filaments; one hex would only
    // mislead (owner's decision, colour suggestions spec "Several colours").
    const hex = combinationOf(filament) === 'single' ? pick.newHex : null;
    const group = newColours.get(key) ?? { key, name: pick.colour.trim(), hex, filamentIds: [] };
    group.filamentIds.push(filament.id);
    newColours.set(key, group);
    aiSignals.set(filament.id, { source: 'ai', newColour: key });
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
