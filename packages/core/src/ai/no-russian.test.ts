import { describe, expect, it } from 'vitest';
import { inRussian } from './no-russian.ts';

describe('inRussian', () => {
  it.each([
    'Муся свободна, остальные печатают ещё час.',
    'Принтер готов, можно снять плиту.',
    'Luna и Tiger',
    'ЧЁРНЫЙ',
    'Что сейчас на Luna',
  ])('knows Russian: %s', (text) => {
    expect(inRussian(text)).toBe(true);
  });

  it.each([
    'Luna вільна, решта друкує ще годину.',
    'Тигр і Муся готові о 18:40, з’їзд о 19:00, під’їзд, об’єкт.',
    'Немає. Зніміть плиту й натисніть «Знято».',
    'Можна не чекати: лишилося 30 с.',
    'Luna is free.',
    '',
  ])('passes Ukrainian and English: %s', (text) => {
    expect(inRussian(text)).toBe(false);
  });

  it('passes a name the farm itself wrote', () => {
    expect(inRussian('На Luna стоїть «Чёрный PLA».', 'Luna: Чёрный PLA, 640 g')).toBe(false);
    expect(inRussian('На Luna стоит «Чёрный PLA», это всё.', 'Luna: Чёрный PLA')).toBe(true);
  });
});
