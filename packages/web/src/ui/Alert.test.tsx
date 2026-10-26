import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Alert } from './Alert.tsx';

describe('Alert', () => {
  it('announces an error at once', () => {
    render(<Alert tone="error">The laser mouse ran away.</Alert>);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('The laser mouse ran away.');
    expect(alert).toHaveAttribute('data-tone', 'error');
  });

  it('announces a warning at once', () => {
    render(<Alert tone="warning">The wand toy is missing a feather.</Alert>);
    expect(screen.getByRole('alert')).toHaveAttribute('data-tone', 'warning');
  });

  it('reads information politely', () => {
    render(<Alert tone="info">Naps are at noon.</Alert>);
    expect(screen.getByRole('status')).toHaveTextContent('Naps are at noon.');
  });

  it('colours only the icon, never the box', () => {
    render(<Alert tone="error">Oops</Alert>);
    const alert = screen.getByRole('alert');
    expect(alert.className).not.toMatch(/bg-(err|check)/);
    expect(alert.querySelector('svg')).toHaveClass('text-err');
  });
});
