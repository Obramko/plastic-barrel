/** What a model accepts besides text. */
export type AiCapability = 'text' | 'images';

/** A place where the farm may ask an AI connection, if the owner picks one for it. */
export type AiUseId =
  | 'colour_suggestions'
  | 'part_suggestions'
  | 'farm_questions'
  | 'docs_questions'
  | 'bed_check';

/**
 * What a use may send besides what it cannot do without; the farm allows each by itself (part
 * suggestions spec, "What is sent").
 */
export type AiUseExtra = 'file_name' | 'product_names' | 'confirmed_objects';

export interface AiUse {
  id: AiUseId;
  /** What a connection must accept to serve the use. */
  needs: readonly AiCapability[];
  /** What it sends only where the farm allowed it. */
  extras: readonly AiUseExtra[];
}

/** Every use the farm has (colour suggestions spec, "Uses"). Each is off until a connection is picked. */
export const AI_USES: readonly AiUse[] = [
  { id: 'colour_suggestions', needs: ['text'], extras: [] },
  {
    id: 'part_suggestions',
    needs: ['text'],
    extras: ['file_name', 'product_names', 'confirmed_objects'],
  },
  { id: 'farm_questions', needs: ['text'], extras: [] },
  { id: 'docs_questions', needs: ['text'], extras: [] },
  { id: 'bed_check', needs: ['text', 'images'], extras: [] },
];

export function isAiUseId(value: string): value is AiUseId {
  return AI_USES.some((use) => use.id === value);
}

/** The extras of a use among these names, in the use's order; null when one is not the use's. */
export function useExtras(use: AiUseId, names: readonly string[]): AiUseExtra[] | null {
  const extras = AI_USES.find((entry) => entry.id === use)?.extras ?? [];
  if (names.some((name) => !extras.some((extra) => extra === name))) return null;
  return extras.filter((extra) => names.includes(extra));
}
