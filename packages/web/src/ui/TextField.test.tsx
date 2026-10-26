import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TextField } from './TextField.tsx';

describe('TextField', () => {
  it('uses 16 px text on a phone, so iOS Safari does not zoom in on focus', () => {
    render(<TextField label="Name" />);
    const input = screen.getByLabelText('Name');
    expect(input).toHaveClass('text-[16px]', 'desk:text-body');
  });
});
