import { clearButtonData, shiftEndButtonData } from '@plastic-barrel/channel-kit';
import { describe, expect, it } from 'vitest';
import { cardButton } from './cards.ts';

const interaction = (data: string) => {
  const { onClick } = cardButton({ text: 'Mittens', data });
  return 'action' in onClick ? onClick.action.interaction : undefined;
};

describe('cardButton', () => {
  it('draws a clearing button with its Material icon, and a plain button without one', () => {
    const run = '00000000-0000-4000-8000-0000000000a1';
    expect(
      cardButton({ text: 'Cleared', data: clearButtonData('c', run), icon: 'cleared' }).icon,
    ).toEqual({ materialIcon: { name: 'check_circle' } });
    expect(
      cardButton({ text: 'Repair, all rejected', data: `pb:rp:${run}`, icon: 'repair' }).icon,
    ).toEqual({ materialIcon: { name: 'construction' } });
    expect(cardButton({ text: 'Going', data: 'pb:go' }).icon).toBeUndefined();
  });

  const location = '0b0f1e2a-1111-4222-8333-444455556666';

  it('asks Google Chat for a dialog on the buttons whose press answers with one', () => {
    // Without OPEN_DIALOG, Chat sends a plain click and drops the dialog the bot answers with.
    expect(interaction(shiftEndButtonData(location, 'o'))).toBe('OPEN_DIALOG');
    expect(interaction(clearButtonData('x', 'a1b2c3d4-0000-4000-8000-000000000001'))).toBe(
      'OPEN_DIALOG',
    );
  });

  it('acts at once on the other answers to the question until when', () => {
    expect(interaction(shiftEndButtonData(location, 'u'))).toBeUndefined();
    expect(interaction(shiftEndButtonData(location, 's'))).toBeUndefined();
    expect(interaction(shiftEndButtonData(location, 't', new Date(0)))).toBeUndefined();
  });
});
