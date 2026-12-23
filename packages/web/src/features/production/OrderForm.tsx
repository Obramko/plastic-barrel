import { Add } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { BackLink, LoadState } from './bits.tsx';
import {
  BASE_MATERIALS,
  ColourRuleEditor,
  newRule,
  type RuleDraft,
  ruleBody,
  ruleProblem,
} from './ColourRuleEditor.tsx';
import { useShownColours } from './deleted.ts';
import { NameDialog } from './NameDialog.tsx';
import { OrderDatesFields } from './OrderDatesFields.tsx';
import { type DatesDraft, datesBody, draftOf } from './orderDates.ts';
import { PartSelect } from './PartSelect.tsx';
import {
  customersQuery,
  filamentProfilesQuery,
  type Margin,
  ORDERS_KEY,
  type Order,
  orderQuery,
  orderSettingsQuery,
  type Part,
  type Product,
  partsQuery,
  productsQuery,
  putCustomer,
} from './queries.ts';

const NO_CUSTOMER = 'none';
const NUMBER_INPUT =
  'field mono min-h-11 w-24 px-3 text-text outline-brass-hi data-[focus-visible]:outline-2 focus-visible:outline-2';

type Kind = 'product' | 'part';
type MarginKind = 'own' | 'percent' | 'count';

/** One colour of one part of the order: a block of the form. */
interface Block {
  key: string;
  part: Part;
  roleId: string;
  title: string;
}

function blockKey(partId: string, roleId: string) {
  return `${partId}:${roleId}`;
}

/** The new order page (spec 2.6, decision 8). */
export function NewOrder() {
  return <OrderLoader orderId={undefined} />;
}

/** Changing an order: the same form, filled with it; its target stays. */
export function EditOrder({ orderId }: { orderId: string }) {
  return <OrderLoader orderId={orderId} />;
}

function OrderLoader({ orderId }: { orderId: string | undefined }) {
  const api = useApi();
  const parts = useQuery(partsQuery(api));
  const products = useQuery(productsQuery(api));
  const settings = useSettings();
  const order = useQuery({ ...orderQuery(api, orderId ?? ''), enabled: orderId !== undefined });
  const own = useQuery({
    ...orderSettingsQuery(api, orderId ?? ''),
    enabled: orderId !== undefined,
  });
  const ready =
    parts.data !== undefined &&
    products.data !== undefined &&
    settings.data !== undefined &&
    (orderId === undefined || (order.data !== undefined && own.data !== undefined));
  if (!ready) {
    return (
      <>
        <BackLink to="/orders">
          <Trans>Orders</Trans>
        </BackLink>
        <LoadState failed={parts.isError || products.isError || order.isError || settings.isError}>
          <Trans>Loading the order…</Trans>
        </LoadState>
      </>
    );
  }
  return (
    <OrderFormView
      parts={parts.data}
      products={products.data}
      farmDeltaE={settings.data.effective.colourMatchDeltaE}
      order={order.data}
      ownDeltaE={own.data?.colourMatchDeltaE ?? null}
    />
  );
}

function OrderFormView({
  parts,
  products,
  farmDeltaE,
  order,
  ownDeltaE,
}: {
  parts: Part[];
  products: Product[];
  farmDeltaE: number;
  order: Order | undefined;
  ownDeltaE: number | null;
}) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'orders.manage');
  // Adding a customer is a catalog change, so it needs the catalog permission the customers panel checks.
  const addCustomers = me != null && can(me, 'catalog.manage');
  const [addingCustomer, setAddingCustomer] = useState(false);
  const customers = useQuery(customersQuery(api));
  const named = useShownColours();
  const profiles = useQuery(filamentProfilesQuery(api));

  const activeProducts = products.filter((product) => !product.archived);
  const activeParts = parts.filter((part) => !part.archived);
  const [kind, setKind] = useState<Kind>(order?.target.kind ?? 'product');
  const [productId, setProductId] = useState(
    order?.target.kind === 'product' ? order.target.productId : (activeProducts[0]?.id ?? ''),
  );
  const [partId, setPartId] = useState(
    order?.target.kind === 'part' ? order.target.partId : (activeParts[0]?.id ?? ''),
  );
  const [due, setDue] = useState<DatesDraft>(() =>
    order === undefined
      ? { total: 10, deadline: '', rows: [] }
      : draftOf(order, (at) => dates.day(new Date(at))),
  );
  const [totalTyped, setTotalTyped] = useState(order !== undefined);
  const [name, setName] = useState(order?.name ?? '');
  const [customerId, setCustomerId] = useState<string | null>(
    order === undefined ? null : (order.customerId ?? NO_CUSTOMER),
  );
  const [margins, setMargins] = useState<Record<string, Margin>>(() =>
    Object.fromEntries((order?.parts ?? []).map((part) => [part.partId, part.margin])),
  );
  const [rules, setRules] = useState<Record<string, RuleDraft>>(() =>
    Object.fromEntries(
      (order?.parts ?? []).flatMap((part) =>
        part.rules.map((rule) => [
          blockKey(part.partId, rule.roleId),
          { ...rule, mode: rule.mode as RuleDraft['mode'] },
        ]),
      ),
    ),
  );
  const [deltaE, setDeltaE] = useState(ownDeltaE ?? farmDeltaE);
  const [deltaTouched, setDeltaTouched] = useState(false);
  const [tried, setTried] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const product = products.find((candidate) => candidate.id === productId);
  const targetParts: { part: Part; margin: Margin | undefined }[] =
    kind === 'product'
      ? (product?.lines ?? []).flatMap((line) => {
          const part = parts.find((candidate) => candidate.id === line.partId);
          return part === undefined ? [] : [{ part, margin: line.margin }];
        })
      : parts
          .filter((candidate) => candidate.id === partId)
          .map((part) => ({ part, margin: undefined }));
  const blocks: Block[] = targetParts.flatMap(({ part }) =>
    [...part.roles]
      .sort((a, b) => a.position - b.position)
      .map((role) => ({
        key: blockKey(part.id, role.id),
        part,
        roleId: role.id,
        title: role.name === '' ? part.name : `${part.name}, ${role.name}`,
      })),
  );
  // A colour an existing order has no rule for accepts anything; a new one starts unchosen.
  const ruleOf = (block: Block): RuleDraft =>
    rules[block.key] ??
    (order === undefined
      ? newRule(block.roleId)
      : { roleId: block.roleId, materials: null, mode: 'any', values: [], effects: null });

  const materials = [
    ...new Set([
      ...BASE_MATERIALS,
      ...(profiles.data ?? []).map((profile) => profile.material.toUpperCase()),
      ...Object.values(rules).flatMap((rule) => rule.materials ?? []),
    ]),
  ];
  const productCustomer = product?.customerId ?? null;
  const chosenCustomer =
    customerId === null
      ? kind === 'product'
        ? productCustomer
        : null
      : customerId === NO_CUSTOMER
        ? null
        : customerId;
  const unit = kind === 'product' ? 'kits' : 'parts';
  const problems = blocks.filter((block) => ruleProblem(ruleOf(block)) !== null);
  const dueBody = datesBody(due);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    setError(null);
    if (name.trim() === '' || problems.length > 0 || blocks.length === 0) return;
    if (dueBody === null) return;
    const { quantity } = dueBody;
    const endOf = (day: string) => dates.instant(day, '23:59').toISOString();
    const body = {
      name: name.trim(),
      deadline: dueBody.deadline === null ? null : endOf(dueBody.deadline),
      earlier: dueBody.earlier.map((date) => ({
        deadline: endOf(date.day),
        quantity: date.quantity,
      })),
      customerId: chosenCustomer,
      parts: targetParts.map(({ part }) => ({
        partId: part.id,
        margin: margins[part.id] ?? null,
        rules: blocks
          .filter((block) => block.part.id === part.id)
          .map((block) => ruleBody(ruleOf(block))),
      })),
    };
    setPending(true);
    try {
      const saved =
        order === undefined
          ? await api.POST('/api/orders', {
              body: {
                ...body,
                target:
                  kind === 'product'
                    ? { kind: 'product', productId, kits: quantity }
                    : { kind: 'part', partId, count: quantity },
              },
            })
          : await api.PATCH('/api/orders/{id}', {
              params: { path: { id: order.id } },
              body: { ...body, quantity },
            });
      if (saved.data === undefined) {
        setError(errorMessage(saved.error) ?? t`The order was not saved.`);
        return;
      }
      const own = deltaE === farmDeltaE ? null : deltaE;
      if (own !== ownDeltaE) {
        await api.PUT('/api/orders/{id}/settings', {
          params: { path: { id: saved.data.id } },
          body: { colourMatchDeltaE: own },
        });
      }
      void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
      void navigate({ to: '/orders/$orderId', params: { orderId: saved.data.id } });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const cancelTo = () =>
    order === undefined
      ? navigate({ to: '/orders' })
      : navigate({ to: '/orders/$orderId', params: { orderId: order.id } });

  if (!manage) {
    return (
      <>
        <BackLink to="/orders">
          <Trans>Orders</Trans>
        </BackLink>
        <p className="m-0 text-muted">
          <Trans>Only people who manage orders can create or change them.</Trans>
        </p>
      </>
    );
  }

  return (
    <>
      <BackLink to="/orders">
        <Trans>Orders</Trans>
      </BackLink>
      <form
        aria-label={order === undefined ? t`New order` : t`Change the order`}
        onSubmit={(event) => void submit(event)}
        noValidate
        className="flex max-w-[60rem] flex-col gap-8"
      >
        <PageHeader
          title={order === undefined ? t`New order` : order.name}
          summary={
            (error !== null || (tried && (problems.length > 0 || dueBody === null))) && (
              <Alert tone="error">
                {error ??
                  (dueBody === null ? (
                    <Trans>The quantities and dates of the order do not add up yet.</Trans>
                  ) : (
                    <Trans>Some colour rules are not finished. Each one says what it misses.</Trans>
                  ))}
              </Alert>
            )
          }
          actions={
            <>
              <Button variant="quiet" onPress={() => void cancelTo()}>
                <Trans>Cancel</Trans>
              </Button>
              <Button type="submit" variant="brass" isPending={pending}>
                {order === undefined ? <Trans>Create order</Trans> : <Trans>Save order</Trans>}
              </Button>
            </>
          }
        />
        <Section title={t`What to make`} divider={false}>
          <div className="grid gap-4 sm:grid-cols-2">
            {order === undefined ? (
              <>
                <SegmentedControl
                  label={t`Target`}
                  layout="stacked"
                  options={[
                    { id: 'product', label: t`Product` },
                    { id: 'part', label: t`Part` },
                  ]}
                  value={kind}
                  onChange={setKind}
                />
                {kind === 'product' ? (
                  <Select
                    label={t`Product`}
                    layout="stacked"
                    options={activeProducts.map((candidate) => ({
                      id: candidate.id,
                      label: candidate.name,
                    }))}
                    value={productId}
                    onChange={setProductId}
                  />
                ) : (
                  <PartSelect
                    label={t`Part`}
                    layout="stacked"
                    parts={activeParts}
                    products={products}
                    value={partId}
                    onChange={setPartId}
                  />
                )}
              </>
            ) : (
              <p className="m-0 sm:col-span-2">
                <span className="text-muted">
                  <Trans>Target:</Trans>
                </span>{' '}
                {targetParts.map(({ part }) => part.name).join(', ')}
              </p>
            )}
          </div>
        </Section>
        <Section title={t`How many and when`}>
          <OrderDatesFields
            unit={unit}
            draft={due}
            onChange={setDue}
            totalTyped={totalTyped}
            onTotalTyped={() => setTotalTyped(true)}
            showProblems={tried}
          />
        </Section>
        <Section title={t`Name and customer`}>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label={t`Name`}
              value={name}
              onChange={setName}
              isRequired
              errorMessage={tried && name.trim() === '' ? t`Give the order a name.` : null}
            />
            <div className="flex flex-col gap-3">
              <Select
                label={t`Customer`}
                layout="stacked"
                options={[
                  { id: NO_CUSTOMER, label: t`No customer` },
                  ...(customers.data ?? [])
                    .filter((customer) => !customer.archived || customer.id === chosenCustomer)
                    .map((customer) => ({ id: customer.id, label: customer.name })),
                ]}
                value={chosenCustomer ?? NO_CUSTOMER}
                onChange={setCustomerId}
                description={
                  customerId === null && productCustomer !== null && kind === 'product'
                    ? t`Taken from the product.`
                    : undefined
                }
              />
              {addCustomers && (
                <Button className="self-start" onPress={() => setAddingCustomer(true)}>
                  <Add size={16} aria-hidden="true" />
                  <Trans>Add customer</Trans>
                </Button>
              )}
            </div>
          </div>
          <NameDialog
            title={t`Add customer`}
            isOpen={addingCustomer}
            onClose={() => setAddingCustomer(false)}
            label={t`Name`}
            submitLabel={t`Add customer`}
            onSubmit={async (customerName) => {
              const { data, error: refused } = await api.POST('/api/customers', {
                body: { name: customerName },
              });
              if (data === undefined) {
                return errorMessage(refused) ?? t`The customer was not added.`;
              }
              putCustomer(queryClient, data);
              setCustomerId(data.id);
              return null;
            }}
          />
        </Section>
        <Section title={t`Spare parts against rejects`}>
          <p className="m-0 max-w-prose text-muted">
            {kind === 'product' ? (
              <Trans>The product’s margin applies unless you set one for this order only.</Trans>
            ) : (
              <Trans>Set a margin for this order, or leave none.</Trans>
            )}
          </p>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {targetParts.map(({ part, margin: productMargin }) => (
              <li key={part.id}>
                <MarginLine
                  part={part}
                  productMargin={productMargin}
                  value={margins[part.id] ?? null}
                  onChange={(margin) => setMargins({ ...margins, [part.id]: margin })}
                />
              </li>
            ))}
          </ul>
        </Section>
        <Section title={t`Colours`}>
          <p className="m-0 max-w-prose text-muted">
            <Trans>
              One rule per colour of a part. A colour without a rule accepts any filament.
            </Trans>
          </p>
          {order !== undefined && (
            <p className="m-0 max-w-prose text-muted">
              <Trans>
                Rows of this order already in queues take the new colours, except a row whose
                colours someone changed in the queue.
              </Trans>
            </p>
          )}
          {blocks.map((block, index) => (
            <ColourRuleEditor
              key={block.key}
              title={block.title}
              rule={ruleOf(block)}
              onChange={(rule) => setRules({ ...rules, [block.key]: rule })}
              materials={materials}
              named={named ?? []}
              distance={{
                value: deltaE,
                farm: farmDeltaE,
                touched: deltaTouched,
                onChange: (value) => {
                  setDeltaE(value);
                  setDeltaTouched(true);
                },
              }}
              orderId={order?.id}
              showProblem={tried}
              onCopyToAll={
                index === 0 && blocks.length > 1
                  ? () => {
                      const source = ruleOf(block);
                      setRules({
                        ...rules,
                        ...Object.fromEntries(
                          blocks.map((other) => [
                            other.key,
                            {
                              ...source,
                              roleId: other.roleId,
                              materials: source.materials === null ? null : [...source.materials],
                              values: [...source.values],
                              effects: source.effects === null ? null : [...source.effects],
                            },
                          ]),
                        ),
                      });
                    }
                  : undefined
              }
            />
          ))}
        </Section>
      </form>
    </>
  );
}

/** The margin of one part for this order: the product's, a percentage or a count of parts. */
function MarginLine({
  part,
  productMargin,
  value,
  onChange,
}: {
  part: Part;
  /** The product line's margin; undefined for an order of one part. */
  productMargin: Margin | undefined;
  value: Margin;
  onChange: (margin: Margin) => void;
}) {
  const { t } = useLingui();
  const name = part.name;
  const kind: MarginKind = value === null ? 'own' : value.kind;
  const fromProduct =
    productMargin === undefined
      ? null
      : productMargin === null
        ? t`The product has none for ${name}.`
        : productMargin.kind === 'percent'
          ? t`The product has ${productMargin.value} % for ${name}.`
          : t`The product has ${productMargin.value} parts for ${name}.`;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-32 font-medium">{name}</span>
        <SegmentedControl
          label={t`Margin: ${name}`}
          labelHidden
          options={[
            { id: 'own', label: productMargin === undefined ? t`None` : t`Product’s` },
            { id: 'percent', label: '%' },
            { id: 'count', label: t`parts` },
          ]}
          value={kind}
          onChange={(next) =>
            onChange(
              next === 'own'
                ? null
                : { kind: next, value: value?.value ?? (next === 'percent' ? 10 : 1) },
            )
          }
        />
        {value !== null && (
          <input
            type="number"
            inputMode="numeric"
            min={0}
            aria-label={
              value.kind === 'percent' ? t`Margin in percent: ${name}` : t`Margin in parts: ${name}`
            }
            value={value.value}
            onChange={(event) => {
              const number = Number.parseInt(event.target.value, 10);
              onChange({ kind: value.kind, value: Number.isNaN(number) ? 0 : Math.max(0, number) });
            }}
            className={NUMBER_INPUT}
          />
        )}
      </div>
      {fromProduct !== null && <p className="m-0 text-meta text-muted">{fromProduct}</p>}
    </div>
  );
}
