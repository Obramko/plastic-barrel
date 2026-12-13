/**
 * Fluidd keeps one camera per printer, an entry's uid or `all`. The farm only swaps a camera for its
 * twin (spec, section 5): these give the value to write, or null to leave Fluidd as it is.
 */

/** After the farm added `farmUid`, the twin of the camera `directUid`. */
export function fluiddAfterAdd(
  active: string | null,
  directUid: string | null,
  farmUid: string,
): string | null {
  return directUid !== null && active === directUid ? farmUid : null;
}

/** After the farm removed `farmUid`; the direct camera is `directUid`, null when it is gone. */
export function fluiddAfterRemove(
  active: string | null,
  farmUid: string,
  directUid: string | null,
): string | null {
  return active === farmUid ? (directUid ?? 'all') : null;
}
