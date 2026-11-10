import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ZoomButton } from './ThumbnailZoom.tsx';

describe('ZoomButton', () => {
  it('is a 44 px target that shows only a small round mark without a border', async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    render(<ZoomButton label="Zoom Bell" onPress={onPress} />);
    const button = screen.getByRole('button', { name: 'Zoom Bell' });
    expect(button).toHaveClass('size-11');
    expect(button).not.toHaveClass('border');
    const mark = button.firstElementChild;
    expect(mark).toHaveClass('size-6', 'rounded-full');
    expect(mark?.className).not.toMatch(/\bborder\b/);
    await user.click(button);
    expect(onPress).toHaveBeenCalledOnce();
  });
});
