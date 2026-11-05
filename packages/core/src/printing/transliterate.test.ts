import { describe, expect, it } from 'vitest';
import { transliterate } from './transliterate.ts';

describe('transliterate', () => {
  it('Ukrainian names are transliterated by the 2010 table', () => {
    expect(transliterate('Котяча вудка')).toBe('Kotiacha vudka');
    expect(transliterate('Їжак Юрко зграя')).toBe('Yizhak Yurko zghraia');
    expect(transliterate('Євген, Йосип і Яна')).toBe('Yevhen, Yosyp i Yana');
    expect(transliterate('Щука Ґава Хвіст Цибуля Чашка Шолом Жук')).toBe(
      'Shchuka Gava Khvist Tsybulia Chashka Sholom Zhuk',
    );
    expect(transliterate('мишеня з ниткою')).toBe('myshenia z nytkoiu');
  });

  it('drops the soft sign and the apostrophe', () => {
    expect(transliterate('Мальва')).toBe('Malva');
    expect(transliterate("м’ятна пʼявка і з'їдена")).toBe('miatna piavka i zidena');
  });

  it('diacritics are dropped and other scripts become _', () => {
    expect(transliterate('Cat Café')).toBe('Cat Cafe');
    expect(transliterate('Smørrebrød Ärger')).toBe('Sm_rrebr_d Arger');
    expect(transliterate('猫 toy')).toBe('_ toy');
    expect(transliterate('ASCII stays: #2 "ears" 50%')).toBe('ASCII stays: #2 "ears" 50%');
  });
});
