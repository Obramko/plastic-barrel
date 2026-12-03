import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { RowPartProgress } from './RowLine.tsx';

// The order: 40 wand handles, 22 made (16 from Night, 6 from Manual), 4 printing from Night.
const ORDER = { needed: 40, made: 22, printing: 4, left: 14 };
const clock = new FakeClock(TEST_NOW);

/** The innermost element whose whole text is `text`, across the spans inside it. */
function shown(text: string): Promise<HTMLElement> {
  return screen.findByText(
    (_, element) =>
      element?.textContent === text &&
      [...(element?.children ?? [])].every((child) => child.textContent !== text),
  );
}

describe('the progress of a row from an order', () => {
  it('an uncapped row leads with what the order still needs and shows its own share below', async () => {
    renderInApp(
      <RowPartProgress
        partName="Wand handle"
        named={false}
        progress={{ target: null, made: 16, printing: 4, left: 14, order: ORDER }}
      />,
      { clock },
    );
    expect(await shown('14 left of the order’s 40')).toBeInTheDocument();
    expect(await shown('From this queue: 16 made, 4 printing')).toBeInTheDocument();
  });

  it('a capped row leads with its own left and the cap, the order below', async () => {
    renderInApp(
      <RowPartProgress
        partName="Wand handle"
        named={false}
        progress={{ target: 10, made: 6, printing: 0, left: 4, order: ORDER }}
      />,
      { clock },
    );
    expect(await shown('4 left from this queue')).toBeInTheDocument();
    expect(await shown('not more than 10')).toBeInTheDocument();
    expect(await shown('The order still needs 14 of 40')).toBeInTheDocument();
  });

  it('a capped row says its made and printing are from here', async () => {
    renderInApp(
      <RowPartProgress
        partName="Wand handle"
        named={false}
        progress={{ target: 10, made: 6, printing: 1, left: 3, order: ORDER }}
      />,
      { clock },
    );
    expect(await shown('6 made here · 1 printing here')).toBeInTheDocument();
  });
});
