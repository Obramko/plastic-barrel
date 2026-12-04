/**
 * The anchor of a heading as GitHub makes it: lower case, spaces to hyphens, punctuation dropped, letters
 * of every script kept as they are. The pages link to headings by these anchors, and the generator's own
 * would turn the Ukrainian «й» into «и».
 */
export function githubSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}
