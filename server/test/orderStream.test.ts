import { describe, expect, it } from 'vitest';
import type { Order } from '../../web/src/api.js';
import {
  extractMessagesFromOrders,
  mergeOrderList,
} from '../../web/src/hooks/useOrderStream.js';

describe('order stream merging and timeline extraction', () => {
  it('merges updates for a 2-item order and extracts chronological status messages', () => {
    const placed: Order = {
      order_id: 'ord-1',
      status: 'PLACED',
      restaurant_name: 'Chaat House 49',
      items: [
        { dish_id: 'D1', name: 'Chole Bhature', quantity: 1, unit_price: 184, line_total: 184 },
        { dish_id: 'D2', name: 'Gulab Jamun', quantity: 1, unit_price: 90, line_total: 90 },
      ],
      total: 274,
      eta_minutes: 32,
      placed_at: '2026-12-27T12:00:00.000Z',
      history: [{ status: 'PLACED', at: '2026-12-27T12:00:00.000Z' }],
    };

    const list1 = mergeOrderList([], placed);
    expect(list1).toHaveLength(1);
    expect(extractMessagesFromOrders(list1)).toHaveLength(1);

    const accepted: Order = {
      ...placed,
      status: 'ACCEPTED',
      history: [
        { status: 'PLACED', at: '2026-12-27T12:00:00.000Z' },
        { status: 'ACCEPTED', at: '2026-12-27T12:00:30.000Z' },
      ],
    };

    const list2 = mergeOrderList(list1, accepted);
    expect(list2).toHaveLength(1);
    expect(list2[0]?.status).toBe('ACCEPTED');
    expect(list2[0]?.items).toHaveLength(2);

    const msgs = extractMessagesFromOrders(list2);
    expect(msgs.map((m) => m.status)).toEqual(['PLACED', 'ACCEPTED']);
    expect(msgs.map((m) => m.key)).toEqual(['ord-1:PLACED', 'ord-1:ACCEPTED']);
  });
});
