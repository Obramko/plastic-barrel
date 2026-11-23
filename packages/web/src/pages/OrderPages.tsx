import { useLingui } from '@lingui/react/macro';
import { useParams } from '@tanstack/react-router';
import { RequireView } from '../features/access/RequireView.tsx';
import { OrderDetail } from '../features/production/OrderDetail.tsx';
import { EditOrder, NewOrder } from '../features/production/OrderForm.tsx';
import { OrdersView } from '../features/production/OrdersView.tsx';

export function OrdersPage() {
  const { t } = useLingui();
  return (
    <RequireView permission="orders.view" title={t`Orders`}>
      <OrdersView />
    </RequireView>
  );
}

export function NewOrderPage() {
  const { t } = useLingui();
  return (
    <RequireView permission="orders.view" title={t`Orders`}>
      <NewOrder />
    </RequireView>
  );
}

export function OrderPage() {
  const { orderId } = useParams({ from: '/orders/$orderId' });
  const { t } = useLingui();
  // A new key per order, so moving between orders starts each page fresh.
  return (
    <RequireView permission="orders.view" title={t`Orders`}>
      <OrderDetail key={orderId} orderId={orderId} />
    </RequireView>
  );
}

export function EditOrderPage() {
  const { orderId } = useParams({ from: '/orders/$orderId/edit' });
  const { t } = useLingui();
  return (
    <RequireView permission="orders.view" title={t`Orders`}>
      <EditOrder key={orderId} orderId={orderId} />
    </RequireView>
  );
}
