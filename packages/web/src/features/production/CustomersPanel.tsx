import { Add, Archive, Edit, Renew } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { useArrival } from '../../app/useArrival.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { Chip, LoadState } from './bits.tsx';
import { NameDialog } from './NameDialog.tsx';
import { type Customer, customersQuery, putCustomer } from './queries.ts';

/**
 * The farm's customers (spec 2.2): a name a product or an order may carry. Adding, renaming and
 * archiving need `catalog.manage`; an archived customer stays on what already names it.
 */
export function CustomersPanel({ arriveAt = null }: { arriveAt?: string | null }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'catalog.manage');
  const customers = useQuery(customersQuery(api));
  const arrival = useArrival(customers.data === undefined ? null : arriveAt);
  const [target, setTarget] = useState<
    { kind: 'add' } | { kind: 'rename'; customer: Customer } | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  const replace = (next: Customer) => putCustomer(queryClient, next);

  async function setArchived(customer: Customer, archived: boolean) {
    const { data, error: refused } = await api.PATCH('/api/customers/{id}', {
      params: { path: { id: customer.id } },
      body: { archived },
    });
    if (data === undefined) setError(errorMessage(refused));
    else {
      setError(null);
      replace(data);
    }
  }

  return (
    <Section
      title={t`Customers`}
      aside={
        manage && (
          <Button onPress={() => setTarget({ kind: 'add' })}>
            <Add size={16} aria-hidden="true" />
            <Trans>Add customer</Trans>
          </Button>
        )
      }
    >
      {customers.data === undefined ? (
        <LoadState failed={customers.isError}>
          <Trans>Loading the customers…</Trans>
        </LoadState>
      ) : customers.data.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            No customers yet. A product or an order may name the customer it is made for.
          </Trans>
        </p>
      ) : (
        <ul className="m-0 flex max-w-[40rem] list-none flex-col border-rule border-b p-0">
          {customers.data.map((customer) => {
            const name = customer.name;
            return (
              <li
                key={customer.id}
                {...arrival(customer.id)}
                className="flex min-h-13 items-center gap-2 rounded-control border-rule border-t px-1 outline-brass-hi focus:outline-2"
              >
                <span className="grow font-medium">{name}</span>
                {customer.archived && <Chip>{t`Archived`}</Chip>}
                {manage && (
                  <>
                    <Button
                      variant="quiet"
                      size="icon"
                      aria-label={t`Rename ${name}`}
                      onPress={() => setTarget({ kind: 'rename', customer })}
                    >
                      <Edit size={16} aria-hidden="true" />
                    </Button>
                    <Button
                      variant="quiet"
                      size="icon"
                      aria-label={customer.archived ? t`Restore ${name}` : t`Archive ${name}`}
                      onPress={() => void setArchived(customer, !customer.archived)}
                    >
                      {customer.archived ? (
                        <Renew size={16} aria-hidden="true" />
                      ) : (
                        <Archive size={16} aria-hidden="true" />
                      )}
                    </Button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <NameDialog
        title={target?.kind === 'rename' ? t`Rename the customer` : t`Add customer`}
        isOpen={target !== null}
        onClose={() => setTarget(null)}
        label={t`Name`}
        submitLabel={target?.kind === 'rename' ? t`Rename` : t`Add customer`}
        initial={target?.kind === 'rename' ? target.customer.name : ''}
        onSubmit={async (name) => {
          const { data, error: refused } =
            target?.kind === 'rename'
              ? await api.PATCH('/api/customers/{id}', {
                  params: { path: { id: target.customer.id } },
                  body: { name },
                })
              : await api.POST('/api/customers', { body: { name } });
          if (data === undefined) return errorMessage(refused);
          replace(data);
          return null;
        }}
      />
    </Section>
  );
}
