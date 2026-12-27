import type { OrderStatusChatMessage } from './hooks/useOrderStream';

export interface TimelineChatInput<TMsg> {
  id: string;
  role: 'user' | 'assistant' | string;
  text: string;
  ts: number;
  msg: TMsg;
}

export type TimelineItem<TMsg> =
  | { kind: 'chat'; key: string; ts: number; orderHint: number; msg: TMsg }
  | {
      kind: 'status';
      key: string;
      ts: number;
      orderHint: number;
      restaurant_name: string;
      status: string;
      at: string;
    };

export function findOrderAnchorMessageTimestamps<TMsg>(
  chatItems: readonly TimelineChatInput<TMsg>[],
  orderIds: Iterable<string>,
): Map<string, number> {
  const anchors = new Map<string, number>();
  const ids = [...orderIds];
  if (ids.length === 0) return anchors;

  for (const item of chatItems) {
    if (item.role !== 'assistant' || !item.text) continue;
    for (const orderId of ids) {
      if (anchors.has(orderId)) continue;
      if (item.text.includes(orderId)) {
        anchors.set(orderId, item.ts);
      }
    }
  }
  return anchors;
}

export function buildChatTimeline<TMsg>(params: {
  chatItems: readonly TimelineChatInput<TMsg>[];
  statusMessages: readonly OrderStatusChatMessage[];
  visibleOrderIds: ReadonlySet<string>;
}): TimelineItem<TMsg>[] {
  const { chatItems, statusMessages, visibleOrderIds } = params;

  const placedAnchors = findOrderAnchorMessageTimestamps(chatItems, visibleOrderIds);

  // Also include any order explicitly referenced by an "Order placed!" message in this chat,
  // even if a slight browser/server clock difference would otherwise exclude placed_at.
  const effectiveVisibleIds = new Set<string>(visibleOrderIds);
  for (const sm of statusMessages) {
    if (effectiveVisibleIds.has(sm.order_id)) continue;
    for (const chat of chatItems) {
      if (chat.role === 'assistant' && chat.text.includes(sm.order_id)) {
        effectiveVisibleIds.add(sm.order_id);
        placedAnchors.set(sm.order_id, chat.ts);
        break;
      }
    }
  }

  // Record each order's PLACED timestamp so we can preserve relative event spacing
  // if we need to shift an order's events after its anchor message due to clock skew.
  const placedEventTsByOrder = new Map<string, number>();
  for (const sm of statusMessages) {
    if (!effectiveVisibleIds.has(sm.order_id)) continue;
    if (sm.status === 'PLACED') {
      const ts = new Date(sm.at).getTime();
      if (!Number.isNaN(ts)) {
        placedEventTsByOrder.set(sm.order_id, ts);
      }
    }
  }

  const items: TimelineItem<TMsg>[] = [];

  for (let i = 0; i < chatItems.length; i++) {
    const c = chatItems[i]!;
    items.push({
      kind: 'chat',
      key: `msg:${c.id}`,
      ts: c.ts,
      orderHint: 0,
      msg: c.msg,
    });
  }

  for (const sm of statusMessages) {
    if (!effectiveVisibleIds.has(sm.order_id)) continue;
    const rawTs = new Date(sm.at).getTime();
    let sortTs = rawTs;

    const anchorTs = placedAnchors.get(sm.order_id);
    if (anchorTs !== undefined) {
      const placedTs = placedEventTsByOrder.get(sm.order_id) ?? rawTs;
      // Ensure PLACED (and all subsequent updates) appear strictly AFTER the
      // "Order placed!" message (and the user's "yes" before it), even when the
      // browser clock is ahead of the server clock.
      const shift = Math.max(0, anchorTs + 1 - placedTs);
      sortTs = rawTs + shift;
    }

    items.push({
      kind: 'status',
      key: `status:${sm.key}`,
      ts: sortTs,
      orderHint: 1,
      restaurant_name: sm.restaurant_name,
      status: sm.status,
      at: sm.at,
    });
  }

  items.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    return a.orderHint - b.orderHint;
  });

  return items;
}
