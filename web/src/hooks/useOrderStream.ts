import { useEffect, useRef, useState } from 'react';
import type { Order } from '../api';

export interface OrderStatusChatMessage {
  key: string;
  order_id: string;
  restaurant_name: string;
  status: string;
  at: string;
}

function extractMessagesFromOrders(orders: Order[]): OrderStatusChatMessage[] {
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

export function useOrderStream(
  enabled: boolean,
  onOrderPlaced?: (order: Order) => void,
) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [statusMessages, setStatusMessages] = useState<OrderStatusChatMessage[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const onOrderPlacedRef = useRef(onOrderPlaced);
  onOrderPlacedRef.current = onOrderPlaced;

  useEffect(() => {
    if (!enabled) return;

    const knownOrderIds = new Set<string>();
    let hasSnapshot = false;
    const es = new EventSource('/api/orders/stream', { withCredentials: true });

    const mergeOrder = (incoming: Order) => {
      setOrders((prev) => {
        const idx = prev.findIndex((o) => o.order_id === incoming.order_id);
        let next: Order[];
        if (idx >= 0) {
          next = [...prev];
          next[idx] = incoming;
        } else {
          next = [incoming, ...prev];
        }
        setStatusMessages(extractMessagesFromOrders(next));
        return next;
      });
    };

    es.addEventListener('snapshot', (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent<string>).data) as { orders: Order[] };
        knownOrderIds.clear();
        for (const o of data.orders) {
          knownOrderIds.add(o.order_id);
        }
        hasSnapshot = true;
        setStreamError(null);
        setOrders(data.orders);
        setStatusMessages(extractMessagesFromOrders(data.orders));
      } catch {
        setStreamError('Failed to parse order stream snapshot.');
      }
    });

    es.addEventListener('order_update', (evt) => {
      try {
        const incoming = JSON.parse((evt as MessageEvent<string>).data) as Order;
        const isNewOrder = hasSnapshot && !knownOrderIds.has(incoming.order_id);
        knownOrderIds.add(incoming.order_id);
        setStreamError(null);
        mergeOrder(incoming);
        if (isNewOrder) {
          onOrderPlacedRef.current?.(incoming);
        }
      } catch {
        setStreamError('Failed to parse order update.');
      }
    });

    es.onerror = () => {
      setStreamError('Live order tracking disconnected. Reconnecting…');
    };

    return () => {
      es.close();
    };
  }, [enabled]);

  return { orders, statusMessages, streamError };
}
