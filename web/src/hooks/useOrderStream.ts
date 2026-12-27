import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchOrders, type Order } from '../api';

export interface OrderStatusChatMessage {
  key: string;
  order_id: string;
  restaurant_name: string;
  status: string;
  at: string;
}

const RECONNECT_DELAY_MS = 3000;
const SILENCE_RECONNECT_MS = 45_000;
const ACTIVE_REFRESH_INTERVAL_MS = 10_000;

export function extractMessagesFromOrders(orders: Order[]): OrderStatusChatMessage[] {
  const items: OrderStatusChatMessage[] = [];
  for (const order of orders) {
    for (const h of order.history) {
      items.push({
        key: `${order.order_id}:${h.status}`,
        order_id: order.order_id,
        restaurant_name: order.restaurant_name,
        status: h.status,
        at: h.at,
      });
    }
  }
  items.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  return items;
}

export function mergeOrderList(prev: Order[], incoming: Order): Order[] {
  const idx = prev.findIndex((o) => o.order_id === incoming.order_id);
  if (idx >= 0) {
    const next = [...prev];
    next[idx] = incoming;
    return next;
  }
  return [incoming, ...prev];
}

export function useOrderStream(
  enabled: boolean,
  onOrderPlaced?: (order: Order) => void,
) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [statusMessages, setStatusMessages] = useState<OrderStatusChatMessage[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const onOrderPlacedRef = useRef(onOrderPlaced);
  onOrderPlacedRef.current = onOrderPlaced;

  const knownOrderIdsRef = useRef<Set<string>>(new Set());
  const hasSnapshotRef = useRef(false);
  const ordersRef = useRef<Order[]>([]);
  ordersRef.current = orders;

  const applySnapshot = useCallback((list: Order[], notifyNew: boolean) => {
    const nextNewOrders: Order[] = [];
    if (notifyNew && hasSnapshotRef.current) {
      for (const o of list) {
        if (!knownOrderIdsRef.current.has(o.order_id)) {
          nextNewOrders.push(o);
        }
      }
    }
    for (const o of list) {
      knownOrderIdsRef.current.add(o.order_id);
    }
    hasSnapshotRef.current = true;
    setOrders(list);
    setStatusMessages(extractMessagesFromOrders(list));
    if (nextNewOrders.length > 0) {
      // Open the newest newly-placed order.
      nextNewOrders.sort(
        (a, b) => new Date(b.placed_at).getTime() - new Date(a.placed_at).getTime(),
      );
      onOrderPlacedRef.current?.(nextNewOrders[0]!);
    }
  }, []);

  const refreshOrders = useCallback(async () => {
    if (!enabled) return;
    try {
      const list = await fetchOrders();
      setStreamError(null);
      applySnapshot(list, true);
    } catch {
      // Keep existing orders visible; SSE reconnect will retry.
    }
  }, [applySnapshot, enabled]);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let es: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let lastEventAt = Date.now();

    const closeEs = () => {
      if (es) {
        es.close();
        es = null;
      }
    };

    const scheduleReconnect = () => {
      if (cancelled || reconnectTimer !== null) return;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        if (!cancelled) connect();
      }, RECONNECT_DELAY_MS);
    };

    const connect = () => {
      closeEs();
      lastEventAt = Date.now();
      const nextEs = new EventSource('/api/orders/stream', { withCredentials: true });
      es = nextEs;

      nextEs.onopen = () => {
        lastEventAt = Date.now();
        setStreamError(null);
      };

      nextEs.addEventListener('snapshot', (evt) => {
        lastEventAt = Date.now();
        try {
          const data = JSON.parse((evt as MessageEvent<string>).data) as { orders: Order[] };
          setStreamError(null);
          applySnapshot(data.orders, true);
        } catch {
          setStreamError('Failed to parse order stream snapshot.');
        }
      });

      nextEs.addEventListener('order_update', (evt) => {
        lastEventAt = Date.now();
        try {
          const incoming = JSON.parse((evt as MessageEvent<string>).data) as Order;
          const isNewOrder =
            hasSnapshotRef.current && !knownOrderIdsRef.current.has(incoming.order_id);
          knownOrderIdsRef.current.add(incoming.order_id);
          setStreamError(null);
          setOrders((prev) => {
            const next = mergeOrderList(prev, incoming);
            setStatusMessages(extractMessagesFromOrders(next));
            return next;
          });
          if (isNewOrder) {
            onOrderPlacedRef.current?.(incoming);
          }
        } catch {
          setStreamError('Failed to parse order update.');
        }
      });

      nextEs.onerror = () => {
        setStreamError('Live order tracking disconnected. Reconnecting…');
        if (nextEs.readyState === EventSource.CLOSED) {
          closeEs();
          scheduleReconnect();
        }
      };
    };

    connect();

    // Watchdog: reconnect if stream closes or goes silent while an order is active,
    // and fall back to GET /api/orders ONLY when an active order exists.
    const watchdog = window.setInterval(() => {
      if (cancelled) return;
      const hasActiveOrder = ordersRef.current.some(
        (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED',
      );
      if (!es || es.readyState === EventSource.CLOSED) {
        connect();
      } else if (hasActiveOrder && Date.now() - lastEventAt > SILENCE_RECONNECT_MS) {
        connect();
      }
      if (hasActiveOrder) {
        void refreshOrders();
      }
    }, ACTIVE_REFRESH_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(watchdog);
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      closeEs();
    };
  }, [applySnapshot, enabled, refreshOrders]);

  return { orders, statusMessages, streamError, refreshOrders };
}
