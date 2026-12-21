/** What a model accepts besides text. */
export type AiCapability = 'text' | 'images';

/** A place where the farm may ask an AI connection, if the owner picks one for it. */
export type AiUseId = 'colour_suggestions';

export interface AiUse {
  id: AiUseId;
  /** What a connection must accept to serve the use. */
  needs: readonly AiCapability[];
}

/** Every use the farm has (colour suggestions spec, "Uses"). Each is off until a connection is picked. */
export const AI_USES: readonly AiUse[] = [{ id: 'colour_suggestions', needs: ['text'] }];

export function isAiUseId(value: string): value is AiUseId {
  return AI_USES.some((use) => use.id === value);
}
