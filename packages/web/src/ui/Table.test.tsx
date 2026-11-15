import { I18nProvider } from '@lingui/react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { i18n } from '../i18n/i18n.ts';
import { Pager, Table, type TableColumn } from './Table.tsx';

interface Toy {
  name: string;
  grams: number;
}

const toys: Toy[] = [
  { name: 'Laser mouse', grams: 22 },
  { name: 'Feather clip', grams: 4 },
];

const columns: TableColumn<Toy>[] = [
  { id: 'name', header: 'Toy', cell: (toy) => toy.name, sortable: true },
  { id: 'grams', header: 'Grams', cell: (toy) => toy.grams, numeric: true, sortable: true },
];

function renderTable(layout: 'table' | 'cards' = 'table') {
  const onSort = vi.fn();
  render(
    <I18nProvider i18n={i18n}>
      <Table
        label="Toys"
        columns={columns}
        rows={toys}
        rowKey={(toy) => toy.name}
        sort={{ column: 'grams', direction: 'desc' }}
        onSort={onSort}
        layout={layout}
      />
    </I18nProvider>,
  );
  return onSort;
}

describe('Table', () => {
  it('says which column it is sorted by and sorts by a header', async () => {
    const onSort = renderTable();
    const table = screen.getByRole('table', { name: 'Toys' });
    const [toy, grams] = within(table).getAllByRole('columnheader');
    expect(grams).toHaveAttribute('aria-sort', 'descending');
    expect(toy).toHaveAttribute('aria-sort', 'none');
    await userEvent.click(within(grams as HTMLElement).getByRole('button', { name: 'Grams' }));
    expect(onSort).toHaveBeenCalledWith({ column: 'grams', direction: 'asc' });
    await userEvent.click(within(toy as HTMLElement).getByRole('button', { name: 'Toy' }));
    expect(onSort).toHaveBeenLastCalledWith({ column: 'name', direction: 'asc' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
  });

  it('becomes a list of two-line cards on a phone', () => {
    renderTable('cards');
    expect(screen.queryByRole('table')).toBeNull();
    const items = within(screen.getByRole('list', { name: 'Toys' })).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Laser mouse');
    expect(items[0]).toHaveTextContent('Grams 22');
  });
});

describe('Pager', () => {
  it('names the rows shown and moves a page', async () => {
    const onPage = vi.fn();
    render(
      <I18nProvider i18n={i18n}>
        <Pager page={1} pageSize={48} total={120} onPage={onPage} />
      </I18nProvider>,
    );
    expect(screen.getByRole('navigation', { name: 'Pages' })).toHaveTextContent('49–96 of 120');
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(onPage).toHaveBeenCalledWith(2);
    await userEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(onPage).toHaveBeenLastCalledWith(0);
  });

  it('cannot go past the last page', () => {
    render(
      <I18nProvider i18n={i18n}>
        <Pager page={2} pageSize={48} total={120} onPage={() => {}} />
      </I18nProvider>,
    );
    expect(screen.getByRole('navigation', { name: 'Pages' })).toHaveTextContent('97–120 of 120');
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  });
});
