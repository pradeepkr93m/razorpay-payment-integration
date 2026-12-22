import { existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { findProduct, products, proPlan } from './catalog.js';
import { GatewayError, type PaymentGateway } from './gateway.js';
import { verifyPaymentSignature, verifyWebhookSignature } from './signature.js';
import { canTransition, type OrderRecord, type OrderStatus, type Store } from './store/index.js';
import { handleSubscriptionEvent, registerSubscriptionRoutes, subscriptionEntity } from './subscriptions.js';

export interface AppDeps {
  config: AppConfig;
  store: Store;
  /** Absent when no test keys are configured; payment routes then answer 500. */
  gateway?: PaymentGateway;
  /** Directory with the built frontend to serve in production (optional). */
  webDist?: string;
  /** Directory that may contain the Apple Pay domain-association file (optional). */
  wellKnownDir?: string;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

/** Razorpay's minimum order amount, in the smallest currency unit. */
const MIN_AMOUNT = 100;
const MISCONFIGURED = { error: 'payment provider misconfigured' };

const createOrderBody = z.object({ productId: z.string().min(1).max(64) });

const verifyBody = z.object({
  razorpay_order_id: z.string().min(1).max(64),
  razorpay_payment_id: z.string().min(1).max(64),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/i, 'expected a hex HMAC-SHA256 signature'),
});

/** Fields of a webhook payload this app reads. Everything else is ignored. */
const webhookBody = z.object({
  event: z.string(),
  /** Unix seconds at which Razorpay raised the event. */
  created_at: z.number().optional(),
  payload: z
    .object({
      payment: z
        .object({
          entity: z
            .object({
              id: z.string(),
              order_id: z.string().nullish(),
              amount: z.number(),
              currency: z.string(),
              method: z.string().nullish(),
              error_code: z.string().nullish(),
              error_description: z.string().nullish(),
            })
            .passthrough(),
        })
        .optional(),
      order: z
        .object({ entity: z.object({ id: z.string(), amount_paid: z.number().optional() }).passthrough() })
        .optional(),
      subscription: z.object({ entity: subscriptionEntity }).optional(),
    })
    .passthrough(),
});

function publicOrder(order: OrderRecord) {
  return {
    orderId: order.orderId,
    productId: order.productId,
    amount: order.amount,
    currency: order.currency,
    status: order.status,
    paymentId: order.paymentId ?? null,
    method: order.method ?? null,
    failureReason: order.failureReason ?? null,
    verified: Boolean(order.verifiedAt),
    webhookConfirmed: Boolean(order.webhookConfirmedAt),
  };
}

export function createApp({ config, store, gateway, webDist, wellKnownDir, logger = console }: AppDeps) {
  const app = express();
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
          frameSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
          connectSrc: ["'self'", 'https://*.razorpay.com'],
          imgSrc: ["'self'", 'data:', 'https:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
        },
      },
    }),
  );

  // Apple Pay domain verification: Apple fetches this exact path over HTTPS and
  // expects 200 + text/plain with no redirect. Drop the file Razorpay gives you
  // into server/well-known/ (it is gitignored).
  app.get('/.well-known/apple-developer-merchantid-domain-association', (_req, res) => {
    const file = wellKnownDir && path.join(wellKnownDir, 'apple-developer-merchantid-domain-association');
    if (!file || !existsSync(file)) {
      res.status(404).type('text/plain').send('Not configured');
      return;
    }
    res.type('text/plain').sendFile(file);
  });

  /*
   * Webhooks are mounted before express.json(): the signature is computed over
   * the raw bytes, so the body must not be parsed and re-serialised first.
   */
  app.post(
    '/api/webhooks/razorpay',
    express.raw({ type: '*/*', limit: '256kb' }),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const secret = config.razorpay.webhookSecret;
        if (!secret) {
          logger.error('[config] payment provider misconfigured, missing: RAZORPAY_WEBHOOK_SECRET');
          res.status(500).json(MISCONFIGURED);
          return;
        }
        const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!verifyWebhookSignature(raw, req.get('x-razorpay-signature'), secret)) {
          logger.warn('[webhook] rejected: invalid signature');
          res.status(400).json({ error: 'Invalid signature' });
          return;
        }

        let parsed: z.infer<typeof webhookBody>;
        try {
          parsed = webhookBody.parse(JSON.parse(raw.toString('utf8')));
        } catch {
          res.status(400).json({ error: 'Malformed payload' });
          return;
        }

        // Razorpay sends a unique x-razorpay-event-id per event and reuses it on
        // retries. Fall back to a body hash so duplicates are still caught.
        const eventId = req.get('x-razorpay-event-id') || `sha256:${createHash('sha256').update(raw).digest('hex')}`;
        const isNew = await store.claimEvent(eventId, parsed.event);
        if (!isNew) {
          logger.info(`[webhook] duplicate ${parsed.event} ${eventId} ignored`);
          res.status(200).json({ status: 'duplicate' });
          return;
        }

        try {
          await handleWebhookEvent(parsed, store, logger);
        } catch (err) {
          // Let Razorpay retry: forget the event id and answer non-2xx.
          await store.releaseEvent(eventId);
          throw err;
        }
        res.status(200).json({ status: 'processed' });
      } catch (err) {
        next(err);
      }
    },
  );

  app.use('/api', cors({ origin: config.corsOrigins }));
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, store: store.kind });
  });

  app.get('/api/config', (_req, res) => {
    res.json({
      mode: 'test',
      configured: config.razorpay.configured,
      keyId: config.razorpay.configured ? config.razorpay.keyId : null,
      webhookConfigured: Boolean(config.razorpay.webhookSecret),
      merchantName: config.merchantName,
      store: store.kind,
      products,
      // Offered only when a Razorpay plan exists for it.
      subscriptionPlan: config.razorpay.planId ? proPlan : null,
    });
  });

  // Refuse the payment routes outright without keys. Logs variable names only.
  const requireRazorpay = (_req: Request, res: Response, next: NextFunction) => {
    if (gateway && config.razorpay.configured) {
      next();
      return;
    }
    logger.error(`[config] payment provider misconfigured, missing: ${config.razorpay.missing.join(', ') || 'gateway'}`);
    res.status(500).json(MISCONFIGURED);
  };

  const orderLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });
  const statusLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });

  app.post('/api/orders', orderLimiter, requireRazorpay, async (req, res, next) => {
    try {
      const body = createOrderBody.safeParse(req.body);
      if (!body.success) {
        res.status(400).json({ error: 'productId is required' });
        return;
      }
      const product = findProduct(body.data.productId);
      if (!product) {
        res.status(404).json({ error: 'Unknown product' });
        return;
      }
      if (!Number.isInteger(product.amount) || product.amount < MIN_AMOUNT) {
        res.status(400).json({ error: `amount must be an integer of at least ${MIN_AMOUNT} (smallest currency unit)` });
        return;
      }

      const receipt = `rcpt_${randomUUID().replaceAll('-', '').slice(0, 30)}`;
      const order = await gateway!.createOrder({
        amount: product.amount,
        currency: product.currency,
        receipt,
        notes: { order_id: receipt, productId: product.id },
      });

      const now = new Date();
      await store.createOrder({
        orderId: order.id,
        receipt,
        productId: product.id,
        amount: order.amount,
        currency: order.currency,
        status: 'created',
        createdAt: now,
        updatedAt: now,
      });

      res.status(201).json({
        orderId: order.id,
        receipt,
        amount: order.amount,
        currency: order.currency,
        keyId: config.razorpay.keyId,
        merchantName: config.merchantName,
        description: product.name,
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orders/:orderId', async (req, res, next) => {
    try {
      const order = await store.getOrder(req.params.orderId);
      if (!order) {
        res.status(404).json({ error: 'Order not found' });
        return;
      }
      res.json(publicOrder(order));
    } catch (err) {
      next(err);
    }
  });

  /*
   * Fallback for when the browser closed before the checkout callback ran: asks
   * Razorpay for the order's payments. Read-only; an order is marked paid only
   * by a verified checkout signature or a signed webhook.
   */
  app.get('/api/order-status/:orderId', statusLimiter, requireRazorpay, async (req, res, next) => {
    try {
      const order = await store.getOrder(String(req.params.orderId));
      if (!order) {
        res.status(404).json({ error: 'Order not found' });
        return;
      }
      const payments = await gateway!.fetchOrderPayments(order.orderId);
      res.json({ orderId: order.orderId, status: order.status, payments });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/payments/verify', requireRazorpay, async (req, res, next) => {
    try {
      const body = verifyBody.safeParse(req.body);
      if (!body.success) {
        res.status(400).json({ verified: false, error: 'Invalid verification payload' });
        return;
      }
      const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body.data;

      // Look the order up in our own store and sign *our* order id, never trust
      // the browser's copy blindly.
      const order = await store.getOrder(razorpay_order_id);
      if (!order) {
        res.status(404).json({ verified: false, error: 'Order not found' });
        return;
      }

      const verified = verifyPaymentSignature({
        orderId: order.orderId,
        paymentId: razorpay_payment_id,
        signature: razorpay_signature,
        keySecret: config.razorpay.keySecret,
      });
      if (!verified) {
        logger.warn(`[verify] signature mismatch for ${order.orderId}`);
        res.status(400).json({ verified: false, error: 'Signature verification failed' });
        return;
      }

      // Repeat of a request already handled. Checked only after the signature, so
      // a tampered request is still rejected on a paid order.
      if (order.status === 'paid' && order.verifiedAt) {
        res.json({ verified: true, order: publicOrder(order) });
        return;
      }

      const patch: Partial<OrderRecord> = { verifiedAt: new Date(), paymentId: razorpay_payment_id };
      if (canTransition(order.status, 'paid')) patch.status = 'paid';
      const updated = await store.updateOrder(order.orderId, patch);
      res.json({ verified: true, order: publicOrder(updated ?? order) });
    } catch (err) {
      next(err);
    }
  });

  registerSubscriptionRoutes(app, {
    config,
    store,
    gateway,
    logger,
    requireRazorpay,
    misconfigured: MISCONFIGURED,
  });

  if (webDist && existsSync(path.join(webDist, 'index.html'))) {
    app.use(express.static(webDist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Never leak stack traces. Of Razorpay's errors, only a 400's description is
  // returned: it tells the caller what to fix. The rest are logged.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof GatewayError) {
      logger.error(`[razorpay] ${err.kind} ${err.code ?? ''}: ${err.message}`);
      switch (err.kind) {
        case 'bad_request':
          res.status(400).json({ error: err.message });
          return;
        case 'misconfigured':
          logger.error('[config] Razorpay rejected the API keys: check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET');
          res.status(500).json(MISCONFIGURED);
          return;
        case 'invalid_plan':
          logger.error('[config] Razorpay does not know this plan: check RAZORPAY_PLAN_ID');
          res.status(500).json(MISCONFIGURED);
          return;
        case 'unavailable':
          res.status(503).json({ error: 'The payment provider is unavailable. Please try again shortly.' });
          return;
        case 'invalid_response':
        case 'rejected':
          res.status(502).json({ error: 'The payment provider could not process the request' });
          return;
      }
    }
    logger.error('[error]', err instanceof Error ? err.message : err);
    // Errors raised by Express itself, such as malformed JSON or an oversized body.
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      res.status(status).json({ error: 'Invalid request' });
      return;
    }
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

async function handleWebhookEvent(
  event: z.infer<typeof webhookBody>,
  store: Store,
  logger: Pick<Console, 'info' | 'warn' | 'error'>,
): Promise<void> {
  const payment = event.payload.payment?.entity;
  if (event.event.startsWith('subscription.')) {
    await handleSubscriptionEvent(
      {
        event: event.event,
        createdAt: event.created_at ?? Math.floor(Date.now() / 1000),
        subscription: event.payload.subscription?.entity,
        payment,
      },
      store,
      logger,
    );
    return;
  }
  const orderId = payment?.order_id ?? event.payload.order?.entity.id;
  if (!orderId) {
    logger.info(`[webhook] ${event.event} has no order id, ignored`);
    return;
  }
  const order = await store.getOrder(orderId);
  if (!order) {
    // Not ours (e.g. a payment link on the same account). Acknowledge so it is not retried.
    logger.info(`[webhook] ${event.event} for unknown order ${orderId}, ignored`);
    return;
  }

  const move = async (to: OrderStatus, patch: Partial<OrderRecord> = {}) => {
    const next = canTransition(order.status, to) ? { ...patch, status: to } : patch;
    await store.updateOrder(order.orderId, next);
    logger.info(`[webhook] ${event.event} ${order.orderId}: ${order.status} -> ${next.status ?? order.status}`);
  };

  switch (event.event) {
    case 'payment.authorized':
      await move('attempted', { paymentId: payment?.id, method: payment?.method ?? undefined });
      return;

    case 'payment.captured':
    case 'order.paid': {
      const paidAmount = payment?.amount ?? event.payload.order?.entity.amount_paid;
      if (paidAmount !== order.amount || (payment && payment.currency !== order.currency)) {
        logger.error(`[webhook] amount mismatch on ${order.orderId}: expected ${order.amount}, got ${paidAmount}`);
        return;
      }
      await move('paid', {
        paymentId: payment?.id ?? order.paymentId,
        method: payment?.method ?? order.method,
        webhookConfirmedAt: new Date(),
        failureReason: undefined,
      });
      return;
    }

    case 'payment.failed':
      await move('failed', {
        paymentId: payment?.id,
        method: payment?.method ?? undefined,
        failureReason: payment?.error_description ?? payment?.error_code ?? 'Payment failed',
      });
      return;

    default:
      logger.info(`[webhook] ${event.event} not handled`);
  }
}

export const defaultPaths = (() => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const serverRoot = path.resolve(here, '..');
  return {
    webDist: path.resolve(serverRoot, '../web/dist'),
    wellKnownDir: path.resolve(serverRoot, 'well-known'),
  };
})();
