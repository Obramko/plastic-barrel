import { describe, expect, it } from 'vitest';
import { activateLocale } from '../i18n/i18n.ts';
import { ApiError, errorMessage, retryQuery } from './api.ts';
import { CatalogError } from './catalog.ts';

describe('errorMessage', () => {
  it('says what a known code means in the app language', () => {
    const body = { error: 'Username already taken', code: 'name_taken' };
    expect(errorMessage(body)).toBe('That name is already taken. Choose another.');
    activateLocale('uk');
    expect(errorMessage(body)).toBe('Це ім’я вже зайняте. Оберіть інше.');
  });

  it('shows the server text for a code it does not know', () => {
    activateLocale('uk');
    expect(errorMessage({ error: 'The litter box is full', code: 'litter_box_full' })).toBe(
      'The litter box is full',
    );
    expect(errorMessage({ error: 'Kibble ran out' })).toBe('Kibble ran out');
  });

  it('gives nothing when the body has no message', () => {
    expect(errorMessage(undefined)).toBeNull();
    expect(errorMessage({ code: 42 })).toBeNull();
  });
});

describe('retryQuery', () => {
  it('does not retry an answer the server will repeat', () => {
    expect(retryQuery(0, new ApiError('GET /api/printers', 403))).toBe(false);
    expect(retryQuery(0, new ApiError('GET /api/printers', 404))).toBe(false);
  });

  it('retries server errors and network failures a few times', () => {
    expect(retryQuery(0, new ApiError('GET /api/printers', 502))).toBe(true);
    expect(retryQuery(2, new TypeError('Failed to fetch'))).toBe(true);
    expect(retryQuery(3, new TypeError('Failed to fetch'))).toBe(false);
  });

  it('does not retry a printer database refusal, which would only ask GitHub again', () => {
    const stop = (code: string) => ({ code, error: 'No', retryAt: null, tokenUsed: false });
    for (const [status, code] of [
      [502, 'catalog_token_rejected'],
      [502, 'catalog_unavailable'],
      [429, 'catalog_rate_limited'],
    ] as const) {
      expect(retryQuery(0, new CatalogError('GET vendors', status, stop(code)))).toBe(false);
    }
    expect(retryQuery(0, new CatalogError('GET vendors', 502, undefined))).toBe(true);
  });
});
