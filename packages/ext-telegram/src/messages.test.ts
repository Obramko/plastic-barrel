import { describe, expect, it } from 'vitest';
import { notificationLine, text } from './messages.ts';

describe('notificationLine', () => {
  it('says what a printer warning is about, in both languages', () => {
    expect(notificationLine('en', 'printer_warning', 'Mittens', 'driver_overheated')).toBe(
      'Mittens: a stepper driver overheated',
    );
    expect(notificationLine('uk', 'printer_warning', 'Mittens', 'host_under_voltage')).toBe(
      'Mittens: низька напруга живлення плати хоста',
    );
    expect(
      notificationLine('en', 'printer_warning', 'Mittens', 'host_under_voltage_since_boot'),
    ).toBe('Mittens: the host board had low voltage since it started');
    expect(
      notificationLine('uk', 'printer_warning', 'Mittens', 'host_under_voltage_since_boot'),
    ).toBe('Mittens: напруга живлення плати хоста просідала після запуску');
    expect(notificationLine('en', 'printer_warning', 'Mittens', 'host_throttled')).toBe(
      'Mittens: the host board is throttling',
    );
    expect(notificationLine('uk', 'printer_warning', 'Mittens', 'host_throttled')).toBe(
      'Mittens: плата хоста знижує частоту (тротлінг)',
    );
  });

  it('still reads for a condition from a newer server', () => {
    expect(notificationLine('en', 'printer_warning', 'Socks', 'cat_on_the_bed')).toBe(
      'Socks: a hardware warning',
    );
    expect(notificationLine('en', 'print_finished', 'Socks')).toBe('Socks: print finished');
  });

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

describe('on-my-way texts', () => {
  it('tells someone without the right to clear plates why they cannot answer', () => {
    expect(text('en').cannotOperate).toBe('Your account cannot clear plates or confirm checks.');
    expect(text('uk').cannotOperate).toBe(
      'Ваш акаунт не має права знімати друк і підтверджувати перевірки.',
    );
  });
});
