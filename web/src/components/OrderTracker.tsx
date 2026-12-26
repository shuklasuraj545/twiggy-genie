import { useState } from 'react';
import { cancelOrderApi, type Order } from '../api';

const STEPS = [
  { key: 'PLACED', label: 'Placed' },
  { key: 'ACCEPTED', label: 'Accepted' },
  { key: 'PREPARING', label: 'Preparing' },
  { key: 'OUT_FOR_DELIVERY', label: 'Out for delivery' },
  { key: 'DELIVERED', label: 'Delivered' },
] as const;

export function formatOrderStatus(status: string): string {
  switch (status) {
    case 'PLACED':
      return 'Placed';
    case 'ACCEPTED':
      return 'Accepted';
    case 'PREPARING':
      return 'Preparing';
    case 'OUT_FOR_DELIVERY':
      return 'Out for delivery';
    case 'DELIVERED':
      return 'Delivered';
    case 'CANCELLED':
      return 'Cancelled';
    default:
      return status;
  }
}

export function OrderTracker({
  order,
  onNewOrder,
  onBack,
}: {
  order: Order;
  onNewOrder: () => void;
  onBack?: () => void;
}) {
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canCancel = order.status === 'PLACED' || order.status === 'ACCEPTED';
  const currentIdx = STEPS.findIndex((s) => s.key === order.status);
  const timeByStatus = new Map(order.history.map((h) => [h.status, h.at]));

  async function handleCancel() {
    setCancelling(true);
    setError(null);
    try {
      await cancelOrderApi(order.order_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel order');
    } finally {
      setCancelling(false);
    }
  }

  return (
    <aside className="rounded-xl border border-stone-200 bg-white p-4 flex flex-col gap-3">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="self-start text-xs font-medium text-orange-700 hover:text-orange-900"
        >
          ← All orders
        </button>
      )}
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-stone-900">Order Tracker</h2>
        <span
          className={`text-xs rounded-full px-2 py-0.5 font-medium shrink-0 ${
            order.status === 'CANCELLED'
              ? 'bg-red-50 text-red-700'
              : order.status === 'DELIVERED'
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-orange-50 text-orange-700'
          }`}
        >
          {formatOrderStatus(order.status)}
        </span>
      </div>

      <div className="text-xs text-stone-600 space-y-0.5">
        <div className="font-medium text-stone-900">{order.restaurant_name}</div>
        <div>Total: ₹{order.total} · ETA: ~{order.eta_minutes} min</div>
        <div className="font-mono text-[10px] text-stone-400 truncate">ID: {order.order_id}</div>
      </div>

      <ol className="space-y-2 border-t border-stone-100 pt-2">
        {STEPS.map((step, idx) => {
          const reached = order.status !== 'CANCELLED' && idx <= currentIdx;
          const ts = timeByStatus.get(step.key);
          return (
            <li key={step.key} className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span
                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                    reached ? 'bg-orange-600' : 'bg-stone-200'
                  }`}
                />
                <span className={reached ? 'font-medium text-stone-900' : 'text-stone-400'}>
                  {step.label}
                </span>
              </div>
              {ts && (
                <span className="text-[10px] text-stone-400">
                  {new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              )}
            </li>
          );
        })}
      </ol>

      {error && (
        <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 p-2 rounded">
          {error}
        </div>
      )}

      <div className="flex gap-2 pt-2 border-t border-stone-100">
        {canCancel && (
          <button
            type="button"
            disabled={cancelling}
            onClick={() => void handleCancel()}
            className="flex-1 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
          >
            {cancelling ? 'Cancelling…' : 'Cancel order'}
          </button>
        )}
        <button
          type="button"
          onClick={onNewOrder}
          className="flex-1 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
        >
          New order
        </button>
      </div>
    </aside>
  );
}
