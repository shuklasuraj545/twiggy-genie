import { EventEmitter } from 'node:events';

export interface OrderUpdateEvent {
  order_id: string;
  user_id: string;
  status: string;
  restaurant_name: string;
  total: number;
  eta_minutes: number;
  placed_at: string;
  history: Array<{ status: string; at: string }>;
}

const emitter = new EventEmitter();
emitter.setMaxListeners(1000);

export function emitOrderUpdate(event: OrderUpdateEvent): void {
  emitter.emit(`order:${event.user_id}`, event);
}

export function subscribeOrderUpdates(
  userId: string,
  listener: (event: OrderUpdateEvent) => void,
): () => void {
  const channel = `order:${userId}`;
  emitter.on(channel, listener);
  return () => {
    emitter.off(channel, listener);
  };
}
