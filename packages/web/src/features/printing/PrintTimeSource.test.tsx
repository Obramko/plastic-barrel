import { I18nProvider } from '@lingui/react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { i18n } from '../../i18n/i18n.ts';
import { PrintTimeSource } from './PrintTimeSource.tsx';

const wrap = (ui: ReactNode) => render(<I18nProvider i18n={i18n}>{ui}</I18nProvider>);

describe('PrintTimeSource', () => {
  it('names a time from finished prints and explains it on hover', async () => {
    const user = userEvent.setup();
    wrap(<PrintTimeSource fromHistory slicerS={12_600} />);
    const button = screen.getByRole('button', { name: 'Time from finished prints' });
    // React Aria shows tooltips only once it has seen a mouse.
    await user.pointer({ coords: { x: 1, y: 1 }, target: document.body });
    await user.hover(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Median of the last finished prints of this version (up to five), pauses left out. Slicer: 3 h 30 min.',
    );
  });

  it('explains it in a popover when pressed, as on a phone', async () => {
    const user = userEvent.setup();
    wrap(<PrintTimeSource fromHistory={false} slicerS={null} />);
    await user.click(screen.getByRole('button', { name: 'Time from the slicer' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'The slicer’s estimate from the file. This version has no finished prints yet.',
    );
  });

  it('inside a link or a button it is a plain mark with its explanation as a title', () => {
    wrap(<PrintTimeSource fromHistory slicerS={null} interactive={false} />);
    expect(screen.queryByRole('button')).toBeNull();
    const label = screen.getByText('Time from finished prints');
    expect(label).toHaveClass('sr-only');
    expect(label.parentElement).toHaveAttribute(
      'title',
      'Median of the last finished prints of this version (up to five), pauses left out.',
    );
  });
});
