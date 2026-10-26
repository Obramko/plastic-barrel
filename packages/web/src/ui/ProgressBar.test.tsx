import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ProgressBar } from './ProgressBar.tsx';

describe('ProgressBar', () => {
  it('reports the share done', () => {
    render(<ProgressBar label="Progress" value={0.62} />);
    const bar = screen.getByRole('progressbar', { name: 'Progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '62');
    expect(bar).not.toHaveAttribute('data-overrun');
  });

  it('marks a run past its estimate and says so in words', () => {
    render(<ProgressBar label="Progress" value={1} overrun valueText="Past estimate by 20 min" />);
    const bar = screen.getByRole('progressbar', { name: 'Progress' });
    expect(bar).toHaveAttribute('data-overrun', 'true');
    expect(bar).toHaveAttribute('aria-valuetext', 'Past estimate by 20 min');
  });

  it('keeps a value out of range inside the bar', () => {
    render(<ProgressBar label="Progress" value={1.4} />);
    expect(screen.getByRole('progressbar', { name: 'Progress' })).toHaveAttribute(
      'aria-valuenow',
      '100',
    );
  });

  it('comes thin by default and large where it leads the page', () => {
    render(
      <>
        <ProgressBar label="Thin" value={0.5} />
        <ProgressBar label="Large" value={0.5} size="large" />
      </>,
    );
    expect(screen.getByRole('progressbar', { name: 'Thin' })).toHaveAttribute('data-size', 'thin');
    expect(screen.getByRole('progressbar', { name: 'Large' })).toHaveAttribute(
      'data-size',
      'large',
    );
  });
});
