import { asc, eq, isNotNull, lte, sql } from 'drizzle-orm';
import { config } from '../config.js';
import type { Database } from '../db/client.js';
import { orderEvents, orders, restaurants } from '../db/schema.js';
import { emitOrderUpdate } from './events.js';

const NEXT_STATUS: Record<string, string | null> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'PREPARING',
  PREPARING: 'OUT_FOR_DELIVERY',
  OUT_FOR_DELIVERY: 'DELIVERED',
  DELIVERED: null,
  CANCELLED: null,
};

export class OrderSimulator {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly stepSeconds: number;
  private readonly nowFn: () => Date;

  constructor(
    private readonly db: Database,
    options?: { stepSeconds?: number; nowFn?: () => Date },
  ) {
    this.stepSeconds = options?.stepSeconds ?? config.SIM_STEP_SECONDS;
    this.nowFn = options?.nowFn ?? (() => new Date());
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.reschedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  async reschedule(): Promise<void> {
    if (this.stopped) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    const [earliest] = await this.db
      .select({ nextTransitionAt: orders.nextTransitionAt })
      .from(orders)
      .where(isNotNull(orders.nextTransitionAt))
      .orderBy(asc(orders.nextTransitionAt))
      .limit(1);

    if (!earliest?.nextTransitionAt || this.stopped) {
      return;
    }

    const delayMs = Math.max(0, earliest.nextTransitionAt.getTime() - this.nowFn().getTime());
    this.timer = setTimeout(() => {
      void this.tick().then(() => this.reschedule());
    }, delayMs);
    this.timer.unref?.();
  }

  async tick(now: Date = this.nowFn()): Promise<number> {
    let transitioned = 0;

    await this.db.transaction(async (tx) => {
      const due = await tx
        .select()
        .from(orders)
        .where(lte(orders.nextTransitionAt, now))
        .for('update', { skipLocked: true });

      for (const order of due) {
        const next = NEXT_STATUS[order.status];
        if (!next) {
          await tx
            .update(orders)
            .set({ nextTransitionAt: null, updatedAt: now })
            .where(eq(orders.id, order.id));
          continue;
        }

        const nextAt =
          next === 'DELIVERED' ? null : new Date(now.getTime() + this.stepSeconds * 1000);

        await tx
          .update(orders)
          .set({
            status: next,
            nextTransitionAt: nextAt,
            updatedAt: now,
          })
          .where(eq(orders.id, order.id));

        await tx.insert(orderEvents).values({
          orderId: order.id,
          status: next,
          at: now,
        });

        const [rest] = await tx
          .select({ name: restaurants.name })
          .from(restaurants)
          .where(eq(restaurants.id, order.restaurantId));

        const events = await tx
          .select()
          .from(orderEvents)
          .where(eq(orderEvents.orderId, order.id))
          .orderBy(orderEvents.id);

        emitOrderUpdate({
          order_id: order.id,
          user_id: order.userId,
          status: next,
          restaurant_name: rest?.name ?? order.restaurantId,
          total: order.total,
          eta_minutes: order.etaMinutes,
          placed_at: order.placedAt.toISOString(),
          history: events.map((e) => ({ status: e.status, at: e.at.toISOString() })),
        });

        transitioned += 1;
      }
    });

    // Keep unused sql import check clean if needed
    void sql;
    return transitioned;
  }
}
