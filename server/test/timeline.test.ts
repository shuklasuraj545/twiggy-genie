import { describe, expect, it } from 'vitest';
import { buildChatTimeline } from '../../web/src/timeline.js';

describe('chat timeline ordering', () => {
  it('places order updates after "yes" and "Order placed!" even when browser clock is ahead of server clock', () => {
    const orderId = '1f93f5c0-6126-4d13-a670-174d1c21da11';

    // Simulate browser clock 2 seconds ahead of server clock (live turn)
    const liveTimeline = buildChatTimeline({
      chatItems: [
        { id: 'u1', role: 'user', text: 'yes', ts: Date.parse('2026-12-27T12:59:35.000Z'), msg: 'yes' },
        {
          id: 'a1',
          role: 'assistant',
          text: `Order placed! Order ID: ${orderId}. Total: Rs 415, ETA: 61 minutes from Chaat House 49.`,
          ts: Date.parse('2026-12-27T12:59:35.001Z'),
          msg: 'placed-reply',
        },
      ],
      statusMessages: [
        {
          key: `${orderId}:PLACED`,
          order_id: orderId,
          restaurant_name: 'Chaat House 49',
          status: 'PLACED',
          at: '2026-12-27T12:59:33.000Z',
        },
        {
          key: `${orderId}:ACCEPTED`,
          order_id: orderId,
          restaurant_name: 'Chaat House 49',
          status: 'ACCEPTED',
          at: '2026-12-27T13:00:03.000Z',
        },
      ],
      visibleOrderIds: new Set([orderId]),
    });

    expect(liveTimeline.map((i) => i.kind === 'chat' ? i.msg : i.status)).toEqual([
      'yes',
      'placed-reply',
      'PLACED',
      'ACCEPTED',
    ]);
    // Displayed server timestamp must be preserved verbatim
    expect(liveTimeline[2]?.kind === 'status' ? liveTimeline[2].at : null).toBe(
      '2026-12-27T12:59:33.000Z',
    );
  });

  it('keeps order updates after "yes" and "Order placed!" after a page refresh (server timestamps)', () => {
    const orderId = '1f93f5c0-6126-4d13-a670-174d1c21da11';

    // After refresh: PLACED row timestamp can still be equal to or slightly before the assistant message row
    const refreshedTimeline = buildChatTimeline({
      chatItems: [
        { id: 'u1', role: 'user', text: 'yes', ts: Date.parse('2026-12-27T12:59:32.900Z'), msg: 'yes' },
        {
          id: 'a1',
          role: 'assistant',
          text: `Order placed! Order ID: ${orderId}. Total: Rs 415.`,
          ts: Date.parse('2026-12-27T12:59:33.500Z'),
          msg: 'placed-reply',
        },
      ],
      statusMessages: [
        {
          key: `${orderId}:PLACED`,
          order_id: orderId,
          restaurant_name: 'Chaat House 49',
          status: 'PLACED',
          at: '2026-12-27T12:59:33.000Z',
        },
        {
          key: `${orderId}:PREPARING`,
          order_id: orderId,
          restaurant_name: 'Chaat House 49',
          status: 'PREPARING',
          at: '2026-12-27T13:00:33.000Z',
        },
      ],
      // Even if visibleOrderIds didn't include it due to clock skew, anchor message keeps it visible
      visibleOrderIds: new Set(),
    });

    expect(refreshedTimeline.map((i) => i.kind === 'chat' ? i.msg : i.status)).toEqual([
      'yes',
      'placed-reply',
      'PLACED',
      'PREPARING',
    ]);
  });
});
