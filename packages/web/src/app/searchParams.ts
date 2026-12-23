import { parseSearchWith, stringifySearchWith } from '@tanstack/react-router';

/**
 * Reads a value of an address as JSON only when writing it back gives the same letters. The router
 * rewrites the address of the page it opens, and an address may come from another program that
 * compares it later: `state=12345678901234567890` must not turn into a rounded number.
 */
function exact(text: string): unknown {
  const value: unknown = JSON.parse(text);
  if (JSON.stringify(value) !== text) throw new SyntaxError('Not as it was written');
  // The router quotes a string only when it would read as something else, such as "12".
  if (typeof value === 'string') JSON.parse(value);
  return value;
}

export const parseSearch = parseSearchWith(exact);
export const stringifySearch = stringifySearchWith(JSON.stringify, exact);
