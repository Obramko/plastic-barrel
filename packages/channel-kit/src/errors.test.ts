import { describe, expect, it } from 'vitest';
import { describeError } from './errors.ts';

describe('describeError', () => {
  it('joins an error with the errors it wraps, in `cause` or in `error` as grammY does', () => {
    const cause = new Error('connect ECONNREFUSED');
    expect(describeError(new Error('fetch failed', { cause }))).toBe(
      'fetch failed: connect ECONNREFUSED',
    );
    const wrapped = Object.assign(new Error('Error in middleware'), { error: new Error('hiss') });
    expect(describeError(wrapped)).toBe('Error in middleware: hiss');
  });

  it('reads the text and the code of an answer body of the API', () => {
    expect(describeError({ error: 'No such printer', code: 'printer_not_found' })).toBe(
      'No such printer (printer_not_found)',
    );
    expect(describeError({ error: 'No such printer' })).toBe('No such printer');
  });

  it('prefers the message a refused request explains itself with', () => {
    const body = {
      statusCode: 400,
      code: 'FST_ERR_VALIDATION',
      error: 'Bad Request',
      message: 'querystring/limit must be <= 200',
    };
    expect(describeError(body)).toBe('querystring/limit must be <= 200 (FST_ERR_VALIDATION)');
  });

  it('reads a body an error wraps', () => {
    const error = new Error('The visit was not told', { cause: { error: 'No such visit' } });
    expect(describeError(error)).toBe('The visit was not told: No such visit');
  });

  it('never prints what else a body holds, which may be a secret', () => {
    expect(describeError({ token: 'catnip' })).toBe('an answer without an error text');
    expect(describeError({ error: 'Refused', token: 'catnip' })).toBe('Refused');
  });

  it('takes a plain text as it is', () => {
    expect(describeError('Bad gateway')).toBe('Bad gateway');
  });
});
