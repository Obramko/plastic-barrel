import { I18nProvider } from '@lingui/react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { i18n } from '../../i18n/i18n.ts';
import { TabIconExplainer } from './TabIconExplainer.tsx';

describe('TabIconExplainer', () => {
  it('is closed until asked, then explains the four levels with an example', async () => {
    render(
      <I18nProvider i18n={i18n}>
        <TabIconExplainer />
      </I18nProvider>,
    );
    const user = userEvent.setup();
    const toggle = screen.getByRole('button', { name: 'What is this icon?' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const list = screen.getByRole('list');
    const levels = within(list)
      .getAllByRole('listitem')
      .map((item) => item.querySelector('[data-level-name]')?.textContent);
    expect(levels).toEqual(['Nothing to do', 'Can go', 'Time to go', 'Trouble']);
    expect(
      screen.getByText(/Mittens waits for her plate: the dot is green until it is time/),
    ).toBeVisible();
  });
});
