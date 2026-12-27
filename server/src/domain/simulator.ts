import { asc, eq, isNotNull, lte, sql } from 'drizzle-orm';
import pino from 'pino';
import { config } from '../config.js';
import type { Database } from '../db/client.js';
import { orderEvents, orders, restaurants } from '../db/schema.js';
import { emitOrderUpdate } from './events.js';

const logger = pino({ name: 'simulator' });

const NEXT_STATUS: Record<string, string | null> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'PREPARING',
  PREPARING: 'OUT_FOR_DELIVERY',
  OUT_FOR_DELIVERY: 'DELIVERED',
  DELIVERED: null,
  CANCELLED: null,
};

function isPoolClosedError(err: unknown): boolean {
  const inspect = (v: unknown, depth = 0): string => {
    if (!v || depth > 2) return '';
    if (typeof v === 'string') return v;
    if (typeof v !== 'object') return '';
    const o = v as { message?: unknown; cause?: unknown };
    return [typeof o.message === 'string' ? o.message : '', inspect(o.cause, depth + 1)].join(' ');
  };
  return /cannot use a pool after calling end|pool is ending/i.test(inspect(err));
}

function extractSafeErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return 'UNKNOWN';
  const o = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof o.code === 'string' && o.code) return o.code;
  if (typeof o.cause?.code === 'string' && o.cause.code) return o.cause.code;
  return 'UNKNOWN';
}

export class OrderSimulator {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly stepSeconds: number;
  private readonly retryDelayMs: number;
  private readonly nowFn: () => Date;
  private readonly onLog: (msg: string) => void;

  constructor(
    private readonly db: Database,
    options?: {
      stepSeconds?: number;
      retryDelayMs?: number;
      nowFn?: () => Date;
      onLog?: (msg: string) => void;
    },
  ) {
    this.stepSeconds = options?.stepSeconds ?? config.SIM_STEP_SECONDS;
    this.retryDelayMs = options?.retryDelayMs ?? 5000;
    this.nowFn = options?.nowFn ?? (() => new Date());
    this.onLog = options?.onLog ?? ((msg) => logger.warn(msg));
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

  private scheduleRetry(): void {
    if (this.stopped) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.timer = setTimeout(() => {
      void this.reschedule();
    }, this.retryDelayMs);
    this.timer.unref?.();
  }

  private handleError(phase: 'tick' | 'reschedule', err: unknown): void {
    if (this.stopped || isPoolClosedError(err)) {
      this.stop();
      return;
    }
    const code = extractSafeErrorCode(err);
    this.onLog(`Order simulator ${phase} error (${code}); retrying in ${this.retryDelayMs}ms.`);
    this.scheduleRetry();
  }

  async reschedule(): Promise<void> {
    if (this.stopped) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    let earliest: { nextTransitionAt: Date | null } | undefined;
    try {
      [earliest] = await this.db
        .select({ nextTransitionAt: orders.nextTransitionAt })
        .from(orders)
        .where(isNotNull(orders.nextTransitionAt))
        .orderBy(asc(orders.nextTransitionAt))
        .limit(1);
    } catch (err) {
      this.handleError('reschedule', err);
      return;
    }

    if (!earliest?.nextTransitionAt || this.stopped) {
      return;
    }

    const delayMs = Math.max(0, earliest.nextTransitionAt.getTime() - this.nowFn().getTime());
    this.timer = setTimeout(() => {
      void this.runTickAndReschedule();
    }, delayMs);
    this.timer.unref?.();
  }

  private async runTickAndReschedule(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.tick();
    } catch (err) {
      this.handleError('tick', err);
      return;
    }
    if (!this.stopped) {
      await this.reschedule();
    }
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
