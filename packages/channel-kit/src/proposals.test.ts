import { describe, expect, it } from 'vitest';
import { PROPOSAL_DATA, type Proposal, proposalMessage } from './proposals.ts';
import { pressAction } from './record.ts';

const ID = '44444444-4444-4444-8444-444444444444';

const view = (rows: Proposal['rows']): Proposal => ({
  id: ID,
  revision: 3,
  state: 'asking',
  text: 'Is it for the order "Holiday wands"?',
  rows,
  awaits: null,
});
const button = (choice: string, label: string, over: object = {}) => ({
  choice,
  label,
  recommended: false,
  tone: null,
  ...over,
});

describe('a proposal in a chat', () => {
  it('keeps its text and rows, and marks the recommended answer and the dangerous one', () => {
    const { text, rows } = proposalMessage(
      view([
        [button('0', 'For the order', { recommended: true }), button('1', 'Outside orders')],
        [button('2', 'Cancel the print', { tone: 'danger' })],
      ]),
    );
    expect(text).toBe('Is it for the order "Holiday wands"?');
    expect(rows).toEqual([
      [
        { text: '✅ For the order', data: `pb:do:${ID}:3:0`, tone: 'success' },
        { text: 'Outside orders', data: `pb:do:${ID}:3:1` },
      ],
      [{ text: 'Cancel the print', data: `pb:do:${ID}:3:2`, tone: 'danger' }],
    ]);
  });

  it('reads the button back, which fits the 64 bytes Telegram gives it', () => {
    const long = { ...view([[button('undo', 'Put 40 back')]]), revision: 999_999 };
    const data = proposalMessage(long).rows[0]?.[0]?.data ?? '';
    expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
    expect(PROPOSAL_DATA.exec(data)?.slice(1)).toEqual([ID, '999999', 'undo']);
    expect(pressAction(data)).toBe('proposal');
  });
});
