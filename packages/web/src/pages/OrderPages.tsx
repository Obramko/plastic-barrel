import { useParams } from '@tanstack/react-router';
import { useStockFeature } from '../app/settings.ts';
import { OrderDetail } from '../features/production/OrderDetail.tsx';
import { EditOrder, NewOrder } from '../features/production/OrderForm.tsx';
import { OrdersView } from '../features/production/OrdersView.tsx';
import { StockHistory } from '../features/production/StockHistory.tsx';
import { StockView } from '../features/production/StockView.tsx';
import { NotFoundPage } from './NotFoundPage.tsx';

export function OrdersPage() {
  return <OrdersView />;
}

export function NewOrderPage() {
  return <NewOrder />;
}

export function OrderPage() {
  const { orderId } = useParams({ from: '/orders/$orderId' });
  // A new key per order, so moving between orders starts each page fresh.
  return <OrderDetail key={orderId} orderId={orderId} />;
}

export function EditOrderPage() {
  const { orderId } = useParams({ from: '/orders/$orderId/edit' });
  return <EditOrder key={orderId} orderId={orderId} />;
}

/** With the stock feature off there is no Stock page at all. */
export function StockPage() {
  if (!useStockFeature()) return <NotFoundPage />;
  return <StockView />;
}

export function StockHistoryPage() {
  const { partId } = useParams({ from: '/stock/$partId' });
  if (!useStockFeature()) return <NotFoundPage />;
  return <StockHistory key={partId} partId={partId} />;
}
