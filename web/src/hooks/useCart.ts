import { useCallback, useEffect, useState } from 'react';
import { fetchCart, updateCartItemApi, type Cart } from '../api';

const EMPTY_CART: Cart = {
  restaurant: null,
  items: [],
  total: 0,
  eta_minutes: null,
  warnings: [],
};

export function useCart(enabled: boolean) {
  const [cart, setCart] = useState<Cart>(EMPTY_CART);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    setError(null);
    try {
      const next = await fetchCart();
      setCart(next);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Cannot reach the server to load your cart.',
      );
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setQuantity = useCallback(async (cartItemId: string, quantity: number) => {
    setError(null);
    try {
      const next = await updateCartItemApi(cartItemId, {
        action: quantity <= 0 ? 'remove' : 'set_quantity',
        ...(quantity > 0 ? { quantity } : {}),
      });
      setCart(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update cart item.');
    }
  }, []);

  return { cart, loading, error, refresh, setQuantity };
}
