import type { Cart } from '../api';

export function CartPanel({
  cart,
  loading = false,
  error = null,
  onRetry,
  onSetQuantity,
}: {
  cart: Cart;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onSetQuantity: (cartItemId: string, quantity: number) => void;
}) {
  return (
    <aside className="rounded-xl border border-stone-200 bg-white p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold text-stone-900">Your Cart</h2>
        {cart.eta_minutes !== null && (
          <span className="text-xs rounded-full bg-orange-50 text-orange-700 px-2 py-0.5 font-medium">
            ~{cart.eta_minutes} min
          </span>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg bg-red-50 border border-red-200 p-2.5 text-xs text-red-700 flex items-center justify-between gap-2"
        >
          <span>{error}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="shrink-0 rounded border border-red-300 bg-white px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {loading && cart.items.length === 0 ? (
        <p className="text-sm text-stone-400">Loading cart…</p>
      ) : !cart.restaurant || cart.items.length === 0 ? (
        <p className="text-sm text-stone-500">Your cart is empty. Ask Genie to add something!</p>
      ) : (
        <>
          <div className="text-xs font-medium text-stone-600">{cart.restaurant.name}</div>
          <ul className="divide-y divide-stone-100">
            {cart.items.map((item) => (
              <li key={item.cart_item_id} className="py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-stone-900 truncate">{item.name}</div>
                  <div className="text-xs text-stone-500">
                    ₹{item.unit_price} × {item.quantity} = ₹{item.line_total}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label={`Decrease ${item.name}`}
                    onClick={() => onSetQuantity(item.cart_item_id, item.quantity - 1)}
                    className="w-6 h-6 rounded border border-stone-200 text-xs hover:bg-stone-100"
                  >
                    −
                  </button>
                  <span className="w-5 text-center text-xs font-medium">{item.quantity}</span>
                  <button
                    type="button"
                    aria-label={`Increase ${item.name}`}
                    onClick={() => onSetQuantity(item.cart_item_id, item.quantity + 1)}
                    className="w-6 h-6 rounded border border-stone-200 text-xs hover:bg-stone-100"
                  >
                    +
                  </button>
                </div>
              </li>
            ))}
          </ul>

          {cart.warnings.map((w, i) => (
            <div key={i} className="text-xs rounded-lg bg-amber-50 text-amber-800 p-2">
              {w}
            </div>
          ))}

          <div className="border-t border-stone-200 pt-2 flex items-center justify-between font-semibold text-sm">
            <span>Total</span>
            <span>₹{cart.total}</span>
          </div>
        </>
      )}
    </aside>
  );
}
