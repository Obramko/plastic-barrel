/** The reading of each Ukrainian letter inside a word (national transliteration, 2010 table). */
const MEDIAL = new Map<string, string>([
  ['а', 'a'],
  ['б', 'b'],
  ['в', 'v'],
  ['г', 'h'],
  ['ґ', 'g'],
  ['д', 'd'],
  ['е', 'e'],
  ['ж', 'zh'],
  ['з', 'z'],
  ['и', 'y'],
  ['і', 'i'],
  ['к', 'k'],
  ['л', 'l'],
  ['м', 'm'],
  ['н', 'n'],
  ['о', 'o'],
  ['п', 'p'],
  ['р', 'r'],
  ['с', 's'],
  ['т', 't'],
  ['у', 'u'],
  ['ф', 'f'],
  ['х', 'kh'],
  ['ц', 'ts'],
  ['ч', 'ch'],
  ['ш', 'sh'],
  ['щ', 'shch'],
  // Inside a word: є, ї, й, ю and я read as a vowel sound; at a word start they add a y (below).
  ['є', 'ie'],
  ['ї', 'i'],
  ['й', 'i'],
  ['ю', 'iu'],
  ['я', 'ia'],
]);

/** The readings of є, ї, й, ю and я when they open a word. */
const INITIAL = new Map<string, string>([
  ['є', 'ye'],
  ['ї', 'yi'],
  ['й', 'y'],
  ['ю', 'yu'],
  ['я', 'ya'],
]);

/** Soft sign and apostrophes: they produce nothing and do not end a word. */
const SILENT = new Set(['ь', "'", '’']);

const LETTER = /\p{L}/u;
const ASCII_KEEP = /[a-z0-9]/;
const MAX_LENGTH = 32;

/** Lower-cased text with Ukrainian letters read as Latin; every other character is kept or becomes a space. */
function transliterate(text: string): string {
  const lower = text.toLowerCase();
  let out = '';
  for (let i = 0; i < lower.length; i++) {
    const char = lower.charAt(i);
    if (char === 'з' && lower.charAt(i + 1) === 'г') {
      out += 'zgh';
      i++;
      continue;
    }
    if (SILENT.has(char)) continue;
    const before = i === 0 ? '' : lower.charAt(i - 1);
    const startsWord = before === '' || (!LETTER.test(before) && !SILENT.has(before));
    const reading = (startsWord && INITIAL.get(char)) || MEDIAL.get(char);
    if (reading !== undefined) {
      out += reading;
    } else {
      out += ASCII_KEEP.test(char) ? char : ' ';
    }
  }
  return out;
}

/**
 * A machine name for a role label, in the shape `isRoleName` accepts: Ukrainian is transliterated,
 * the result is lower-cased, every run of other characters becomes one underscore, leading characters
 * are dropped until a letter, and the result is cut to 32 characters with no trailing underscore.
 * Returns an empty string when the label has no letter to keep.
 */
export function machineNameFromLabel(label: string): string {
  return transliterate(label)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .slice(0, MAX_LENGTH)
    .replace(/_+$/, '');
}
