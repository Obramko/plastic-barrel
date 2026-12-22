import { I18nProvider } from '@lingui/react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activateLocale, i18n } from '../../i18n/i18n.ts';
import { PartSelect, type PartSelectProps } from './PartSelect.tsx';

const PARTS = [
  { id: 'wand-lid', name: 'Lid' },
  { id: 'mouse-lid', name: 'Lid' },
  { id: 'clip', name: 'Clip' },
  { id: 'spare', name: 'Pom-pom' },
];
const PRODUCTS = [
  { id: 'wand', name: 'Cat wand', archived: false, lines: ['wand-lid', 'clip'] },
  { id: 'mouse', name: 'Laser mouse', archived: false, lines: ['mouse-lid', 'clip'] },
].map((product) => ({ ...product, lines: product.lines.map((partId) => ({ partId })) }));

function show(props: Partial<PartSelectProps> = {}) {
  const onChange = vi.fn();
  const view = (value: string) => (
    <I18nProvider i18n={i18n}>
      <PartSelect
        label="Part"
        parts={PARTS}
        products={PRODUCTS}
        value={value}
        onChange={onChange}
        {...props}
      />
    </I18nProvider>
  );
  const { rerender } = render(view(props.value ?? ''));
  return { onChange, choose: (value: string) => rerender(view(value)) };
}

const field = () => screen.getByRole('button', { name: /Part/ });

/** The open list as its headings with the options under each; '' is a block without a heading. */
async function sections() {
  await userEvent.setup().click(field());
  const list = await screen.findByRole('listbox');
  return within(list)
    .getAllByRole('group')
    .map((group) => {
      const heading = group.getAttribute('aria-labelledby');
      return [
        heading === null ? '' : document.getElementById(heading)?.textContent,
        within(group)
          .getAllByRole('option')
          .map((option) => option.textContent),
      ];
    });
}

describe('PartSelect', () => {
  beforeEach(() => activateLocale('en'));

  it('lists the parts under their products, a part of two under both, the rest last', async () => {
    show();
    expect(await sections()).toEqual([
      ['Cat wand', ['Lid', 'ClipAlso in Laser mouse']],
      ['Laser mouse', ['Lid', 'ClipAlso in Cat wand']],
      ['No product', ['Pom-pom']],
    ]);
  });

  it('puts the other choices on top, before the products', async () => {
    show({
      first: [
        { id: 'new', label: 'New part…' },
        { id: 'none', label: 'Not a part' },
      ],
    });
    expect((await sections())[0]).toEqual(['', ['New part…', 'Not a part']]);
  });

  it('says in the closed field which product the part belongs to', () => {
    const { choose } = show();
    choose('wand-lid');
    expect(field()).toHaveTextContent('Lid · Cat wand');
    choose('mouse-lid');
    expect(field()).toHaveTextContent('Lid · Laser mouse');
    choose('clip');
    expect(field()).toHaveTextContent('Clip · Cat wand, Laser mouse');
    choose('spare');
    expect(field()).toHaveTextContent(/^Pom-pom$/);
  });

  it('gives the same part from any product it is under', async () => {
    const user = userEvent.setup();
    const { onChange } = show();
    for (const index of [0, 1]) {
      await user.click(field());
      await user.click((await screen.findAllByRole('option', { name: 'Clip' }))[index] as Element);
      expect(onChange).toHaveBeenLastCalledWith('clip');
    }
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('counts a part of an archived product only as a part of no product', async () => {
    show({ products: PRODUCTS.map((p) => ({ ...p, archived: p.id === 'mouse' })) });
    expect(await sections()).toEqual([
      ['Cat wand', ['Lid', 'Clip']],
      ['No product', ['Lid', 'Pom-pom']],
    ]);
  });

  it('is a plain list while no part is in a product', async () => {
    show({ products: [] });
    await userEvent.setup().click(field());
    expect(await screen.findAllByRole('option')).toHaveLength(4);
    expect(screen.queryByText('No product')).toBeNull();
  });

  it('keeps the choices above and the parts apart when no product heads the parts', () => {
    const first = (fresh: string[]) => [
      { id: 'new', label: 'New part…' },
      { id: 'none', label: 'Not a part' },
      ...fresh.map((id) => ({ id, label: id, section: 'New parts of this file' })),
    ];
    const view = (fresh: string[]) => (
      <I18nProvider i18n={i18n}>
        <PartSelect
          label="Part"
          parts={PARTS}
          products={undefined}
          first={first(fresh)}
          value="new"
          onChange={() => {}}
        />
      </I18nProvider>
    );
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(view(['Collar bell']));
    rerender(view(['Mouse lid']));
    rerender(view([]));
    rerender(view(['Mouse lid', 'Collar bell']));
    expect(field()).toHaveTextContent('New part…');
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
