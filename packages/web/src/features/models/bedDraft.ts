import { circleBed, rectangleBed } from '@plastic-barrel/core';
import type { BedView } from '../../app/api.ts';

/** A bed as the forms edit it: a rectangle or a circle by size, and the height. */
export interface BedDraft {
  shape: 'rectangle' | 'circle';
  width: number;
  depth: number;
  diameter: number;
  height: number;
}

export const NEW_BED: BedDraft = {
  shape: 'rectangle',
  width: 220,
  depth: 220,
  diameter: 180,
  height: 250,
};

export function draftOf(bed: BedView): BedDraft {
  return {
    shape: bed.shape === 'circle' ? 'circle' : 'rectangle',
    width: Math.round(bed.width),
    depth: Math.round(bed.depth),
    diameter: Math.round(bed.width),
    height: Math.round(bed.maxHeight),
  };
}

/** The bed the API takes. A shaped outline from a source becomes a plain rectangle or circle. */
export function bedOf(draft: BedDraft) {
  return {
    polygon:
      draft.shape === 'circle' ? circleBed(draft.diameter) : rectangleBed(draft.width, draft.depth),
    exclude: [],
    maxHeight: draft.height,
  };
}

/** "0.4, 0.6" as a list without blanks or repeats. */
export function splitList(text: string): string[] {
  return [
    ...new Set(
      text
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== ''),
    ),
  ];
}
