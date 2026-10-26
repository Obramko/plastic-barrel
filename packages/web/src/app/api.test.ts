import { describe, expect, it } from 'vitest';
import { ApiError, retryQuery } from './api.ts';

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
});
