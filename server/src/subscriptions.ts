import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { proPlan } from './catalog.js';
import type { AppConfig } from './config.js';
import type { PaymentGateway } from './gateway.js';
import { verifySubscriptionSignature } from './signature.js';
import type { Store, SubscriptionRecord, SubscriptionStatus } from './store/index.js';

type Logger = Pick<Console, 'info' | 'warn' | 'error'>;

const nowInSeconds = () => Math.floor(Date.now() / 1000);

const futureTime = (name: string) =>
  z
    .number(`${name} must be a Unix time in seconds`)
    .int(`${name} must be a Unix time in seconds`)
    .refine((value) => value > nowInSeconds(), `${name} must be in the future`);

const createBody = z
  .object({
    totalCount: z
      .number('totalCount must be a whole number')
      .int('totalCount must be a whole number')
      .min(1, 'totalCount must be at least 1')
      .max(120, 'totalCount must be at most 120')
      .default(proPlan.totalCount),
    startAt: futureTime('startAt').optional(),
    expireBy: futureTime('expireBy').optional(),
  })
  .refine((body) => !body.startAt || !body.expireBy || body.expireBy > body.startAt, 'expireBy must be after startAt');

const verifyBody = z.object({
  razorpay_payment_id: z.string().min(1).max(64),
  razorpay_subscription_id: z.string().min(1).max(64),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/i),
});

const terminal: ReadonlySet<SubscriptionStatus> = new Set(['cancelled', 'completed', 'expired']);

/**
 * Whether the customer should have the product now. A failed charge (`pending`)
 * keeps access while Razorpay retries; `halted`, `paused` and `cancelled` remove
 * it. A finished subscription keeps access to the end of the last paid cycle.
 */
export function hasAccess(sub: SubscriptionRecord, now = nowInSeconds()): boolean {
  if (sub.status === 'active' || sub.status === 'pending') return true;
  return sub.status === 'completed' && (sub.currentEnd ?? 0) > now;
}

/**
 * Status after an event. Several events can share a second and arrive in any
 * order, so finished subscriptions never change, `authenticated` only follows
 * `created`, and events older than the newest one seen are ignored.
 */
export function nextStatus(
  sub: Pick<SubscriptionRecord, 'status' | 'lastEventAt'>,
  to: SubscriptionStatus,
  eventAt: number,
): SubscriptionStatus {
  if (terminal.has(sub.status)) return sub.status;
  if (to === 'authenticated') return sub.status === 'created' ? to : sub.status;
  return eventAt < sub.lastEventAt ? sub.status : to;
}

function publicSubscription(sub: SubscriptionRecord) {
  return {
    subscriptionId: sub.subscriptionId,
    status: sub.status,
    hasAccess: hasAccess(sub),
    verified: Boolean(sub.verifiedAt),
    totalCount: sub.totalCount,
    paidCount: sub.paidCount,
    currentEnd: sub.currentEnd ?? null,
    nextChargeAt: sub.chargeAt ?? null,
  };
}

export interface SubscriptionRouteDeps {
  config: AppConfig;
  store: Store;
  gateway?: PaymentGateway;
  logger: Logger;
  /** Answers 500 when the API keys are missing. */
  requireRazorpay: RequestHandler;
  misconfigured: { error: string };
}

export function registerSubscriptionRoutes(app: Express, deps: SubscriptionRouteDeps): void {
  const { config, store, gateway, logger, requireRazorpay, misconfigured } = deps;
  const createLimiter = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false });

  app.post(
    '/api/create-subscription',
    createLimiter,
    requireRazorpay,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const planId = config.razorpay.planId;
        if (!planId) {
          logger.error('[config] payment provider misconfigured, missing: RAZORPAY_PLAN_ID');
          res.status(500).json(misconfigured);
          return;
        }
        const body = createBody.safeParse(req.body ?? {});
        if (!body.success) {
          res.status(400).json({ error: body.error.issues[0]?.message ?? 'Invalid request' });
          return;
        }

        const created = await gateway!.createSubscription({
          planId,
          totalCount: body.data.totalCount,
          startAt: body.data.startAt,
          expireBy: body.data.expireBy,
          notes: { plan_key: proPlan.key },
        });

        const now = new Date();
        await store.createSubscription({
          ...created,
          planId,
          quantity: 1,
          customerNotify: true,
          paidCount: 0,
          lastEventAt: 0,
          charges: [],
          createdAt: now,
          updatedAt: now,
        });

        res.status(201).json({
          id: created.subscriptionId,
          short_url: created.shortUrl,
          status: created.status,
          keyId: config.razorpay.keyId,
          merchantName: config.merchantName,
          description: proPlan.name,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get('/api/subscriptions/:subscriptionId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sub = await store.getSubscription(String(req.params.subscriptionId));
      if (!sub) {
        res.status(404).json({ error: 'Subscription not found' });
        return;
      }
      res.json(publicSubscription(sub));
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/verify-subscription',
    requireRazorpay,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = verifyBody.safeParse(req.body);
        if (!body.success) {
          res.status(400).json({ verified: false, error: 'Invalid verification payload' });
          return;
        }
        const { razorpay_payment_id, razorpay_subscription_id, razorpay_signature } = body.data;

        const sub = await store.getSubscription(razorpay_subscription_id);
        if (!sub) {
          res.status(404).json({ verified: false, error: 'Subscription not found' });
          return;
        }
        const verified = verifySubscriptionSignature({
          paymentId: razorpay_payment_id,
          subscriptionId: sub.subscriptionId,
          signature: razorpay_signature,
          keySecret: config.razorpay.keySecret,
        });
        if (!verified) {
          logger.warn(`[verify] signature mismatch for ${sub.subscriptionId}`);
          res.status(400).json({ verified: false, error: 'Signature verification failed' });
          return;
        }

        if (!sub.verifiedAt) {
          await store.updateSubscription(sub.subscriptionId, {
            verifiedAt: new Date(),
            authPaymentId: razorpay_payment_id,
          });
        }
        // Only `created` moves here. The subscription becomes active by webhook,
        // which may already have arrived.
        await store.updateSubscription(sub.subscriptionId, { status: 'authenticated' }, 'created');
        const current = await store.getSubscription(sub.subscriptionId);
        res.json({ verified: true, subscription: publicSubscription(current ?? sub) });
      } catch (err) {
        next(err);
      }
    },
  );
}

/** Fields read from payload.subscription.entity. */
export const subscriptionEntity = z
  .object({
    id: z.string(),
    plan_id: z.string().nullish(),
    quantity: z.number().nullish(),
    total_count: z.number().nullish(),
    paid_count: z.number().nullish(),
    current_start: z.number().nullish(),
    current_end: z.number().nullish(),
    charge_at: z.number().nullish(),
    end_at: z.number().nullish(),
  })
  .passthrough();

export interface SubscriptionEvent {
  event: string;
  /** Unix seconds at which Razorpay raised the event. */
  createdAt: number;
  subscription?: z.infer<typeof subscriptionEntity>;
  payment?: { id: string; amount: number; currency: string };
}

const statusByEvent: Record<string, SubscriptionStatus | undefined> = {
  'subscription.authenticated': 'authenticated',
  'subscription.activated': 'active',
  'subscription.charged': 'active',
  'subscription.resumed': 'active',
  'subscription.pending': 'pending',
  'subscription.halted': 'halted',
  'subscription.paused': 'paused',
  'subscription.cancelled': 'cancelled',
  'subscription.completed': 'completed',
};

/** Applies a verified subscription.* webhook. Safe to run more than once. */
export async function handleSubscriptionEvent(event: SubscriptionEvent, store: Store, logger: Logger): Promise<void> {
  const entity = event.subscription;
  const target = statusByEvent[event.event];
  if (!entity || (!target && event.event !== 'subscription.updated')) {
    logger.info(`[webhook] ${event.event} not handled`);
    return;
  }

  // The payment id makes each charge count once, however often it is delivered.
  if (event.event === 'subscription.charged' && event.payment) {
    const { id, amount, currency } = event.payment;
    const isNew = await store.recordCharge(
      entity.id,
      { paymentId: id, amount, currency, chargedAt: event.createdAt },
      entity.paid_count ?? undefined,
    );
    if (isNew) logger.info(`[webhook] ${entity.id} charged ${amount} ${currency} (${id})`);
  }

  // Compare-and-set: re-read and decide again if another event changed the
  // status in between.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const sub = await store.getSubscription(entity.id);
    if (!sub) {
      logger.info(`[webhook] ${event.event} for unknown subscription ${entity.id}, ignored`);
      return;
    }
    if (terminal.has(sub.status) || event.createdAt < sub.lastEventAt) {
      logger.info(`[webhook] ${event.event} ${entity.id}: older or already ${sub.status}, status kept`);
      return;
    }

    const status = target ? nextStatus(sub, target, event.createdAt) : sub.status;
    const saved = await store.updateSubscription(
      entity.id,
      {
        status,
        lastEventAt: event.createdAt,
        planId: entity.plan_id ?? sub.planId,
        quantity: entity.quantity ?? sub.quantity,
        totalCount: entity.total_count ?? sub.totalCount,
        currentStart: entity.current_start ?? sub.currentStart,
        currentEnd: entity.current_end ?? sub.currentEnd,
        endAt: entity.end_at ?? sub.endAt,
        // null means that no further charge is planned.
        chargeAt: entity.charge_at === undefined ? sub.chargeAt : entity.charge_at,
      },
      sub.status,
    );
    if (saved) {
      logger.info(`[webhook] ${event.event} ${entity.id}: ${sub.status} -> ${status}`);
      if (status === 'pending') logger.warn(`[dunning] ${entity.id}: charge failed, ask the customer to update payment`);
      if (status === 'halted') logger.warn(`[dunning] ${entity.id}: retries exhausted, access removed`);
      return;
    }
  }
  // The caller answers non-2xx, so Razorpay delivers the event again.
  throw new Error(`Could not update subscription ${entity.id}: too many concurrent changes`);
}
