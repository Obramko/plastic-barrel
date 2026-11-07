import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TextField } from './TextField.tsx';

describe('TextField', () => {
  it('uses 16 px text on a phone, so iOS Safari does not zoom in on focus', () => {
    render(<TextField label="Name" />);
    const input = screen.getByLabelText('Name');
    // `text-label` is 1rem, 16 px.
    expect(input).toHaveClass('text-label', 'desk:text-body');
  });

  it('keeps a secret out of the browser password manager', () => {
    render(<TextField label="API key" secret />);
    const field = screen.getByLabelText('API key');
    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveAttribute('autocomplete', 'off');
    expect(field).toHaveAttribute('spellcheck', 'false');
    expect(field).toHaveAttribute('data-1p-ignore');
    expect(field).toHaveAttribute('data-lpignore', 'true');
  });
});
