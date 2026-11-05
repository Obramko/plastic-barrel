/** The Ukrainian letters of the 2010 table, in lower case; є, ї, й, ю, я depend on their place. */
const LETTERS: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'h',
  ґ: 'g',
  д: 'd',
  е: 'e',
  ж: 'zh',
  з: 'z',
  и: 'y',
  і: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ь: '',
};

/** The letters written one way at the start of a word and another way inside it. */
const BY_PLACE: Record<string, [string, string]> = {
  є: ['ye', 'ie'],
  ї: ['yi', 'i'],
  й: ['y', 'i'],
  ю: ['yu', 'iu'],
  я: ['ya', 'ia'],
};

/** The marks Ukrainian writes as an apostrophe. */
const APOSTROPHES = new Set(['’', 'ʼ', "'", '`']);

/** Whether every character is ASCII. */
const isAscii = (text: string) => [...text].every((char) => (char.codePointAt(0) ?? 128) < 128);
const isLetter = (char: string | undefined) => char !== undefined && /\p{L}/u.test(char);
const isCyrillic = (char: string | undefined) =>
  char !== undefined && /\p{Script=Cyrillic}/u.test(char);

/**
 * Text in ASCII for a printer that takes no UTF-8 in file names (M2b spec 3.1, R6): Ukrainian by
 * the official 2010 table (є, ї, й, ю, я give Ye, Yi, Y, Yu, Ya at the start of a word, `зг` gives
 * `zgh`, the soft sign and the apostrophe are dropped), letters with diacritics without them, and
 * any other character that is not ASCII as `_`.
 */
export function transliterate(text: string): string {
  const chars = [...text.normalize('NFC')];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i] ?? '';
    const lower = char.toLowerCase();
    const upper = char !== lower;
    const before = chars[i - 1];
    if (APOSTROPHES.has(char)) {
      // An apostrophe inside a Ukrainian word goes; one elsewhere stays when it is ASCII.
      if (char === "'" && !(isCyrillic(before) && isCyrillic(chars[i + 1]))) out += char;
      continue;
    }
    const startsWord = !isLetter(before) && !(before !== undefined && APOSTROPHES.has(before));
    let latin: string | undefined;
    const placed = BY_PLACE[lower];
    if (placed !== undefined) latin = startsWord ? placed[0] : placed[1];
    else if (lower === 'г' && before?.toLowerCase() === 'з') latin = 'gh';
    else latin = LETTERS[lower];
    if (latin !== undefined) {
      out += upper && latin !== '' ? latin.charAt(0).toUpperCase() + latin.slice(1) : latin;
      continue;
    }
    if (isAscii(char)) {
      out += char;
      continue;
    }
    const bare = char.normalize('NFD').replace(/\p{M}/gu, '');
    out += bare !== '' && isAscii(bare) ? bare : '_';
  }
  return out;
}
