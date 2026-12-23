import { I18nProvider } from '@lingui/react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { i18n } from '../../i18n/i18n.ts';
import { type GramsLeft, SpoolGramsSource, useShownGrams } from './SpoolGrams.tsx';

const wrap = (ui: ReactNode) => render(<I18nProvider i18n={i18n}>{ui}</I18nProvider>);

/** 16 g by the farm, 118 g by Spoolman: Whiskers takes 3.5 % more. */
const short: GramsLeft = {
  remainingG: 15.8,
  spoolmanG: 118.2,
  correction: { printerId: 'whiskers', printerName: 'Whiskers', share: 0.0354 },
};
const several: GramsLeft = {
  ...short,
  correction: { printerId: null, printerName: null, share: null },
};

function Line({
  spool = short,
  name = 'grams',
  printerId,
}: {
  spool?: GramsLeft;
  name?: string;
  printerId?: string;
}) {
  const shown = useShownGrams(spool);
  return (
    <p data-testid={name}>
      {Math.round(shown.grams ?? 0)} g
      <SpoolGramsSource spool={spool} printerId={printerId} shown={shown} />
    </p>
  );
}

const plain = (element: HTMLElement) => element.textContent?.replaceAll('\u00a0', ' ');

describe('SpoolGramsSource', () => {
  it('explains a corrected number on hover', async () => {
    const user = userEvent.setup();
    wrap(<Line printerId="whiskers" />);
    // React Aria shows tooltips only once it has seen a mouse.
    await user.pointer({ coords: { x: 1, y: 1 }, target: document.body });
    await user.hover(screen.getByRole('button', { name: 'Corrected weight' }));
    expect(plain(await screen.findByRole('tooltip'))).toBe(
      'Corrected for this printer: it takes 3.5 % more plastic than Spoolman counts. Spoolman has 118 g.',
    );
  });

  it('a press shows Spoolman’s number and explains it, the next one goes back', async () => {
    const user = userEvent.setup();
    wrap(<Line printerId="whiskers" />);
    const line = screen.getByTestId('grams');
    expect(line).toHaveTextContent('16 g');
    await user.click(within(line).getByRole('button', { name: 'Corrected weight' }));
    expect(line).toHaveTextContent('118 g');
    expect(plain(await screen.findByRole('dialog'))).toBe(
      'Spoolman’s weight. Corrected for this printer: 16 g.',
    );
    await user.click(within(line).getByRole('button', { name: 'Spoolman’s weight' }));
    expect(line).toHaveTextContent('16 g');
    expect(await screen.findByRole('dialog')).toHaveTextContent(/^Corrected for this printer/);
    await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('switches each number on its own', async () => {
    const user = userEvent.setup();
    wrap(
      <>
        <Line name="now" />
        <Line name="next" />
      </>,
    );
    await user.click(within(screen.getByTestId('now')).getByRole('button'));
    expect(screen.getByTestId('now')).toHaveTextContent('118 g');
    expect(screen.getByTestId('next')).toHaveTextContent('16 g');
  });

  it('names another printer, and says so when several made the difference', () => {
    wrap(<SpoolGramsSource spool={short} printerId="tom" />);
    const title = () => screen.getByText('Corrected weight').parentElement?.title;
    expect(title()?.replaceAll('\u00a0', ' ')).toBe(
      'Corrected for Whiskers: it takes 3.5 % more plastic than Spoolman counts. Spoolman has 118 g.',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says it was on several printers', () => {
    wrap(<SpoolGramsSource spool={several} printerId="whiskers" />);
    const title = screen.getByText('Corrected weight').parentElement?.title;
    expect(title?.replaceAll('\u00a0', ' ')).toBe(
      'Corrected for the printers it was on. Spoolman has 118 g.',
    );
  });

  it('says a printer takes less', () => {
    const correction = { printerId: 'tom', printerName: 'Tom', share: -0.02 };
    wrap(<SpoolGramsSource spool={{ ...short, correction }} />);
    expect(screen.getByText('Corrected weight').parentElement?.title).toMatch(
      /^Corrected for Tom: it takes 2.% less plastic/,
    );
  });

  it('shows nothing while both numbers are the same in whole grams', () => {
    const { container } = wrap(
      <SpoolGramsSource spool={{ ...short, remainingG: 118.4, spoolmanG: 118.2 }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
