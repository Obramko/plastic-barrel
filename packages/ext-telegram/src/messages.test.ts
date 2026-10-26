import { describe, expect, it } from 'vitest';
import { notificationLine } from './messages.ts';

describe('notificationLine', () => {
  it('names the printer for printer notifications', () => {
    expect(notificationLine('en', 'print_finished', 'Mittens')).toBe('Mittens: print finished');
  });

  it('words a rate-limited import without a printer, by whether a token was used', () => {
    expect(notificationLine('en', 'catalog_rate_limited', '', 'anonymous')).toBe(
      'Printer database: GitHub limited the import. A GitHub token in Farm settings raises the limit.',
    );
    expect(notificationLine('en', 'catalog_rate_limited', '', 'token')).toMatch(/even with/);
    expect(notificationLine('uk', 'catalog_rate_limited', '', 'anonymous')).toBe(
      'База принтерів: GitHub обмежив імпорт. Токен GitHub у налаштуваннях ферми піднімає обмеження.',
    );
  });
});
