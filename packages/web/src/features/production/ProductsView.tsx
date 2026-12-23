import { Add, ChevronRight } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Chip, LoadState, ROW, TH } from './bits.tsx';
import { CustomersPanel } from './CustomersPanel.tsx';
import { NameDialog } from './NameDialog.tsx';
import {
  customersQuery,
  PRODUCTS_KEY,
  type Product,
  partsQuery,
  productsQuery,
} from './queries.ts';

/**
 * The products list (spec 2.2): each product, its customer and the parts in one kit; then customers.
 * Opened with a customer, it goes to that customer's line.
 */
export function ProductsView({ customer }: { customer?: string }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const me = useMe().data;
  const manage = me != null && can(me, 'catalog.manage');
  const products = useQuery(productsQuery(api));
  const parts = useQuery(partsQuery(api));
  const customers = useQuery(customersQuery(api));
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const listed = (products.data ?? []).filter((product) => product.archived === archived);

  return (
    <>
      <PageHeader
        title={t`Products`}
        summary={<span>{t`A product is a kit of parts`}</span>}
        actions={
          manage && (
            <Button variant="brass" onPress={() => setAdding(true)}>
              <Add size={16} aria-hidden="true" />
              <Trans>Add product</Trans>
            </Button>
          )
        }
      />
      <Checkbox isSelected={archived} onChange={setArchived} className="self-start">
        <Trans>Show archived</Trans>
      </Checkbox>
      {products.data === undefined ? (
        <LoadState failed={products.isError}>
          <Trans>Loading the products…</Trans>
        </LoadState>
      ) : listed.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          {archived ? (
            <Trans>No product is archived.</Trans>
          ) : (
            <Trans>
              No products yet. A product is what an order asks for, such as a cat wand made of a
              handle and two feather clips.
            </Trans>
          )}
        </p>
      ) : (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={TH}>
                <Trans>Product</Trans>
              </th>
              <th className={`${TH} hidden sm:table-cell`}>
                <Trans>Customer</Trans>
              </th>
              <th className={TH}>
                <Trans>Parts per kit</Trans>
              </th>
            </tr>
          </thead>
          <tbody>
            {listed.map((product) => (
              <tr key={product.id} className={ROW}>
                <td className="px-3 py-2">
                  <Link
                    to="/products/$productId"
                    params={{ productId: product.id }}
                    className="flex min-h-11 items-center font-medium text-text no-underline hover:text-brass-hi"
                  >
                    {product.name}
                  </Link>
                </td>
                <td className="hidden px-3 py-2 sm:table-cell">
                  {customers.data?.find((customer) => customer.id === product.customerId)?.name ?? (
                    <span className="text-faint">—</span>
                  )}
                </td>
                <td className="px-3 py-2">
                  <span className="flex items-center justify-between gap-3">
                    <span className="flex flex-wrap gap-1">
                      {product.lines.map((line) => (
                        <Chip key={line.partId}>
                          {parts.data?.find((part) => part.id === line.partId)?.name ?? '…'} ×
                          {line.quantity}
                        </Chip>
                      ))}
                    </span>
                    <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {/* The products stand above the customers, so their line has its place once they are here. */}
      <CustomersPanel arriveAt={products.isPending ? null : (customer ?? null)} />
      <NameDialog
        title={t`Add product`}
        isOpen={adding}
        onClose={() => setAdding(false)}
        label={t`Name`}
        submitLabel={t`Add product`}
        onSubmit={async (name) => {
          const { data, error } = await api.POST('/api/products', {
            body: { name, customerId: null, lines: [] },
          });
          if (data === undefined) return errorMessage(error);
          queryClient.setQueryData<Product[]>(PRODUCTS_KEY, (list) => [...(list ?? []), data]);
          void navigate({ to: '/products/$productId', params: { productId: data.id } });
          return null;
        }}
      />
    </>
  );
}
