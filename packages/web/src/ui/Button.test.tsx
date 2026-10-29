import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button.tsx';

describe('Button', () => {
  it('shows a spinner while its work is pending and ignores presses', async () => {
    const onPress = vi.fn();
    render(
      <Button isPending onPress={onPress}>
        Save
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('data-pending', 'true');
    expect(button.querySelector('[data-spinner]')).not.toBeNull();
    await userEvent.setup().click(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('keeps the spinner turning when the system asks for less motion: it shows work, not decoration', () => {
    render(<Button isPending>Save</Button>);
    const spinner = screen.getByRole('button', { name: 'Save' }).querySelector('[data-spinner]');
    expect(spinner).toHaveClass('animate-spin');
    expect(spinner).not.toHaveClass('motion-reduce:animate-none');
  });

  it('shows no spinner when idle', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' }).querySelector('[data-spinner]')).toBeNull();
  });

  it.each([
    ['md', 'min-h-11'],
    ['lg', 'min-h-13'],
    ['icon', 'size-11'],
  ] as const)('keeps a %s button at least 44 px tall', (size, height) => {
    render(
      <Button size={size} aria-label="Close">
        x
      </Button>,
    );
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass(height);
  });
});
