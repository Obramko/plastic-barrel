import type { BedLook } from '../hooks.ts';

/** What the model is told before it judges one picture of a bed (empty bed check spec, "The look"). */
export const BED_CHECK_SYSTEM = `You look at one picture from a camera on a 3D printer, taken before the next print starts.
Is the print bed empty, so that a new print can start on it?
Answer with exactly one word:
empty - you can see the bed surface and nothing is left on it
not_empty - a printed part, a piece of one, plastic lines or any object lies on the bed
cannot_tell - too dark, too bright, blurred, the bed is out of view or mostly hidden, or you are unsure
What belongs to the printer (print head, frame, cables, a logo printed on the bed, worn or stained patches of the surface, glare) and what stands behind the printer is not an object on the bed.
Being wrong with "empty" can break the printer. When in doubt, answer cannot_tell.`;

/** The request that goes with the picture. */
export const BED_CHECK_REQUEST = 'Is the bed in this picture empty? One word.';

/**
 * The model's answer as a state; anything but one of the three words is `cannot_tell`. A model may
 * explain itself after the word: "not_empty" still counts then, "empty" does not, since what follows
 * may take it back.
 */
export function readBedCheck(answer: string): BedLook['state'] {
  const text = answer.toLowerCase();
  if (/^[^a-z]*not_empty\b/.test(text)) return 'not_empty';
  return /^[^a-z]*empty[^a-z]*$/.test(text) ? 'empty' : 'cannot_tell';
}
