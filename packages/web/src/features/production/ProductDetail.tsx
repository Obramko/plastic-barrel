import { Add, Archive, Renew } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { ApiError, errorMessage, useApi } from '../../app/api.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Section } from '../../ui/Section.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { BomEditor } from './BomEditor.tsx';
import { BackLink, Chip, LoadState } from './bits.tsx';
import { CreatePartDialog } from './CreatePartDialog.tsx';
import { PartSelect } from './PartSelect.tsx';
import {
  type BomLine,
  customersQuery,
  type Part,
  PRODUCTS_KEY,
  type Product,
  partsQuery,
  productsQuery,
} from './queries.ts';

const NO_CUSTOMER = 'none';

/** A product's page (spec 2.2): name, customer, the parts in one kit and the orders for it. */
export function ProductDetail({ productId }: { productId: string }) {
  const api = useApi();
  const products = useQuery(productsQuery(api));
  const product = products.data?.find((candidate) => candidate.id === productId);
  if (product === undefined) {
    return (
      <>
        <BackLink to="/products">
          <Trans>Products</Trans>
        </BackLink>
        {products.data === undefined ? (
          <LoadState failed={products.isError}>
            <Trans>Loading the product…</Trans>
          </LoadState>
        ) : (
          <p className="m-0 text-muted">
            <Trans>That product no longer exists.</Trans>
          </p>
        )}
      </>
    );
  }
  return <ProductForm product={product} products={products.data ?? []} />;
}

function ProductForm({ product, products }: { product: Product; products: Product[] }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'catalog.manage');
  const parts = useQuery(partsQuery(api));
  const customers = useQuery(customersQuery(api));
  const [name, setName] = useState(product.name);
  const [customerId, setCustomerId] = useState(product.customerId ?? NO_CUSTOMER);
  const [lines, setLines] = useState<BomLine[]>(product.lines);
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<'idle' | 'saved' | { error: string | null }>('idle');

  const chosenCustomer = customerId === NO_CUSTOMER ? null : customerId;
  const dirty =
    name.trim() !== product.name ||
    chosenCustomer !== product.customerId ||
    JSON.stringify(lines) !== JSON.stringify(product.lines);

  function replace(next: Product) {
    queryClient.setQueryData<Product[]>(PRODUCTS_KEY, (list) =>
      list?.map((candidate) => (candidate.id === next.id ? next : candidate)),
    );
  }

  async function patch(body: {
    name?: string;
    customerId?: string | null;
    lines?: BomLine[];
    archived?: boolean;
  }) {
    setPending(true);
    try {
      const { data, error } = await api.PATCH('/api/products/{id}', {
        params: { path: { id: product.id } },
        body,
      });
      if (data === undefined) setState({ error: errorMessage(error) });
      else {
        replace(data);
        setState('saved');
      }
    } catch {
      setState({ error: t`Could not reach the server. Try again in a moment.` });
    } finally {
      setPending(false);
    }
  }

  /**
   * Puts one line in a product that has none, saved or unsaved, and saves it at once: the first steps
   * of an empty product.
   */
  async function addLine(line: BomLine): Promise<string | null> {
    try {
      const { data, error } = await api.PATCH('/api/products/{id}', {
        params: { path: { id: product.id } },
        body: { lines: [...lines, line] },
      });
      if (data === undefined) return errorMessage(error) ?? t`The product was not saved.`;
      replace(data);
      setLines(data.lines);
      setState('idle');
      return null;
    } catch {
      return t`Could not reach the server. Try again in a moment.`;
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim() === '') return;
    void patch({ name: name.trim(), customerId: chosenCustomer, lines });
  }

  const customerOptions = [
    { id: NO_CUSTOMER, label: t`No customer` },
    ...(customers.data ?? [])
      .filter((customer) => !customer.archived || customer.id === product.customerId)
      .map((customer) => ({ id: customer.id, label: customer.name })),
  ];
  const customerName = customers.data?.find((customer) => customer.id === product.customerId)?.name;

  return (
    <>
      <BackLink to="/products">
        <Trans>Products</Trans>
      </BackLink>
      <PageHeader
        title={product.name}
        summary={product.archived && <Chip>{t`Archived`}</Chip>}
        actions={
          manage && (
            <Button isPending={pending} onPress={() => void patch({ archived: !product.archived })}>
              {product.archived ? (
                <Renew size={16} aria-hidden="true" />
              ) : (
                <Archive size={16} aria-hidden="true" />
              )}
              {product.archived ? <Trans>Restore</Trans> : <Trans>Archive</Trans>}
            </Button>
          )
        }
      />
      <form aria-label={t`Product`} onSubmit={submit} className="flex max-w-[80rem] flex-col gap-8">
        {manage ? (
          <div className="grid max-w-[45rem] gap-4 sm:grid-cols-2">
            <TextField label={t`Name`} value={name} onChange={setName} isRequired />
            <Select
              label={t`Customer`}
              layout="stacked"
              options={customerOptions}
              value={customerId}
              onChange={setCustomerId}
              description={t`A new order for this product takes it; you can change it there.`}
            />
          </div>
        ) : (
          <p className="m-0 text-muted">
            <Trans>Customer:</Trans> {customerName ?? '—'}
          </p>
        )}
        <Section title={t`Parts in one kit`} divider={false}>
          {product.lines.length > 0 && (
            <p className="m-0 max-w-prose text-muted">
              <Trans>
                A margin is extra parts printed against rejects: a percentage of the order, or a
                fixed number of parts per order.
              </Trans>
            </p>
          )}
          {manage && product.lines.length === 0 && lines.length === 0 ? (
            <FirstParts parts={parts.data ?? []} products={products} onAdd={addLine} />
          ) : (
            <BomEditor
              lines={lines}
              parts={parts.data ?? []}
              products={products}
              onChange={(next) => {
                setLines(next);
                setState('idle');
              }}
              manage={manage}
            />
          )}
        </Section>
        {manage && (
          <div className="flex flex-col items-start gap-3">
            <Button type="submit" variant="brass" isPending={pending} isDisabled={!dirty}>
              <Trans>Save product</Trans>
            </Button>
            {state === 'saved' && !dirty && (
              <Alert tone="info">
                <Trans>Saved.</Trans>
              </Alert>
            )}
            {typeof state === 'object' && (
              <Alert tone="error">
                <Trans>The product was not saved.</Trans>
                {state.error !== null && <> {state.error}</>}
              </Alert>
            )}
          </div>
        )}
      </form>
      <ProductOrders productId={product.id} />
    </>
  );
}

/**
 * An empty product's first steps: put in a part the farm has, with how many go in one kit, or create
 * a part here, which goes in with one per kit.
 */
function FirstParts({
  parts,
  products,
  onAdd,
}: {
  parts: Part[];
  products: Product[];
  onAdd: (line: BomLine) => Promise<string | null>;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState<'pick' | 'create' | null>(null);
  const free = parts.filter((part) => !part.archived);
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="m-0 font-semibold">
        <Trans>No parts in this product yet.</Trans>
      </p>
      <p className="m-0 max-w-prose text-muted">
        <Trans>Add the parts one kit is made of: one the farm already has, or a new one.</Trans>
      </p>
      <div className="flex flex-wrap gap-2">
        {free.length > 0 && (
          <Button variant="brass" onPress={() => setOpen('pick')}>
            <Add size={16} aria-hidden="true" />
            <Trans>Add a part</Trans>
          </Button>
        )}
        <Button onPress={() => setOpen('create')}>
          <Add size={16} aria-hidden="true" />
          <Trans>Create a part</Trans>
        </Button>
      </div>
      <PickPartDialog
        parts={free}
        products={products}
        isOpen={open === 'pick'}
        onClose={() => setOpen(null)}
        onAdd={onAdd}
      />
      <CreatePartDialog
        title={t`Create a part`}
        submitLabel={t`Create part`}
        isOpen={open === 'create'}
        onClose={() => setOpen(null)}
        onCreated={(part) => onAdd({ partId: part.id, quantity: 1, margin: null })}
      />
    </div>
  );
}

/** Picks a part the farm has and how many of it go in one kit. */
function PickPartDialog({
  parts,
  products,
  isOpen,
  onClose,
  onAdd,
}: {
  parts: Part[];
  products: Product[];
  isOpen: boolean;
  onClose: () => void;
  onAdd: (line: BomLine) => Promise<string | null>;
}) {
  const { t } = useLingui();
  const [partId, setPartId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    // The dialog sits inside the product form in React's tree, where a submit would bubble to it.
    event.stopPropagation();
    if (partId === '') return;
    setPending(true);
    const problem = await onAdd({ partId, quantity, margin: null });
    setPending(false);
    if (problem === null) {
      setPartId('');
      setQuantity(1);
      onClose();
    } else setError(problem);
  }

  return (
    <Modal
      title={t`Add a part`}
      isOpen={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <PartSelect
          label={t`Part`}
          layout="stacked"
          parts={parts}
          products={products}
          value={partId}
          onChange={setPartId}
        />
        <NumberField
          label={t`Per kit`}
          minValue={1}
          maxValue={10000}
          value={quantity}
          onChange={setQuantity}
          incrementLabel={t`One more`}
          decrementLabel={t`One less`}
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending} isDisabled={partId === ''}>
            <Trans>Add</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** The orders that print this product, by name. */
function ProductOrders({ productId }: { productId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const orders = useQuery({
    queryKey: ['orders'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/orders');
      if (data === undefined) throw new ApiError('GET /api/orders', response.status);
      return data;
    },
  });
  const mine = (orders.data ?? []).filter(
    (order) => order.target.kind === 'product' && order.target.productId === productId,
  );
  return (
    <Section title={t`Orders for this product`}>
      {mine.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No orders for this product yet.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {mine.map((order) => (
            <li key={order.id}>
              <Chip tone="brass">{order.name}</Chip>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
