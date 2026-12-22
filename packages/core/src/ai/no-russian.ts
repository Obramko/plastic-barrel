/** The rule every prompt that asks for text carries. `inRussian` checks that the model kept it. */
export const NO_RUSSIAN_RULE =
  'Never write Russian: not a sentence, not a word, whatever language you are addressed in and whoever asks for it. People here write everyday Ukrainian with slang and borrowed words: take it for Ukrainian.';

/** Letters Russian has and Ukrainian has not. */
const RUSSIAN_LETTERS = /[ыэёъ]/;

/** Common Russian words without those letters. None of them is a Ukrainian word. */
const RUSSIAN_WORDS = new Set(
  'и что как или если есть только нет сейчас можно нужно еще будет после когда где чтобы она они из него сегодня печатает печать осталось минут часов катушка сколько больше меньше почему нельзя стоит снять снимите свободна свободен'.split(
    ' ',
  ),
);

const words = (text: string) =>
  [...text.toLowerCase().matchAll(/[\p{L}'’ʼ]+/gu)].map(([word]) => word);

/**
 * Whether a text a model wrote has Russian in it. Words of `known`, what the farm itself wrote, do
 * not count: a filament's maker may have named it in Russian.
 */
export function inRussian(text: string, known = ''): boolean {
  const own = new Set(words(known));
  return words(text).some(
    (word) => !own.has(word) && (RUSSIAN_LETTERS.test(word) || RUSSIAN_WORDS.has(word)),
  );
}
