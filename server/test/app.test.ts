import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { PaymentGateway } from '../src/gateway.js';
import { hmacSha256Hex } from '../src/signature.js';
import { MemoryStore } from '../src/store/index.js';

const KEY_SECRET = 'unit_test_key_secret';
const WEBHOOK_SECRET = 'unit_test_webhook_secret';
const silent = { info() {}, warn() {}, error() {} };

const config = loadConfig({
  RAZORPAY_KEY_ID: 'rzp_test_unitTestKey01',
  RAZORPAY_KEY_SECRET: KEY_SECRET,
  RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
});

let seq = 0;
const fakeGateway: PaymentGateway = {
  async createOrder(params) {
    seq += 1;
    return { id: `order_fake${seq}`, amount: params.amount, currency: params.currency, receipt: params.receipt, status: 'created' };
  },
};

function setup() {
  const store = new MemoryStore();
  const app = createApp({ config, store, gateway: fakeGateway, logger: silent });
  return { store, app };
}

function sendWebhook(app: ReturnType<typeof setup>['app'], body: object, eventId: string, secret = WEBHOOK_SECRET) {
  const raw = JSON.stringify(body);
  return request(app)
    .post('/api/webhooks/razorpay')
    .set('content-type', 'application/json')
    .set('x-razorpay-event-id', eventId)
    .set('x-razorpay-signature', hmacSha256Hex(raw, secret))
    .send(raw);
}

function paymentEvent(event: string, orderId: string, amount: number, extra: Record<string, unknown> = {}) {
  return {
    entity: 'event',
    event,
    payload: {
      payment: {
        entity: { id: 'pay_fake1', order_id: orderId, amount, currency: 'INR', method: 'upi', ...extra },
      },
    },
  };
}

describe('config', () => {
  it('refuses live keys', () => {
    expect(() => loadConfig({ RAZORPAY_KEY_ID: 'rzp_live_abc', RAZORPAY_KEY_SECRET: 'x' })).toThrow(/Live/);
  });

  it('never exposes secrets through /api/config', async () => {
    const { app } = setup();
    const res = await request(app).get('/api/config');
    expect(res.status).toBe(200);
    expect(res.body.keyId).toBe('rzp_test_unitTestKey01');
    expect(JSON.stringify(res.body)).not.toContain(KEY_SECRET);
    expect(JSON.stringify(res.body)).not.toContain(WEBHOOK_SECRET);
  });
});

describe('POST /api/orders', () => {
  it('prices the order on the server and ignores a client amount', async () => {
    const { app, store } = setup();
    const res = await request(app).post('/api/orders').send({ productId: 'ebook', amount: 1 });
    expect(res.status).toBe(201);
    expect(res.body.amount).toBe(49900);
    expect((await store.getOrder(res.body.orderId))?.status).toBe('created');
  });

  it('answers 503 with a clear message when keys are missing', async () => {
    const app = createApp({ config: loadConfig({}), store: new MemoryStore(), logger: silent });
    const res = await request(app).post('/api/orders').send({ productId: 'coffee' });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/test keys/);
  });

  it('rejects unknown products', async () => {
    const { app } = setup();
    expect((await request(app).post('/api/orders').send({ productId: 'nope' })).status).toBe(404);
  });
});

describe('POST /api/payments/verify', () => {
  let ctx: ReturnType<typeof setup>;
  let orderId: string;

  beforeEach(async () => {
    ctx = setup();
    orderId = (await request(ctx.app).post('/api/orders').send({ productId: 'coffee' })).body.orderId;
  });

  it('marks the order paid when the signature is valid', async () => {
    const res = await request(ctx.app)
      .post('/api/payments/verify')
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: 'pay_ok1',
        razorpay_signature: hmacSha256Hex(`${orderId}|pay_ok1`, KEY_SECRET),
      });
    expect(res.status).toBe(200);
    expect(res.body.verified).toBe(true);
    expect(res.body.order.status).toBe('paid');
  });

  it('rejects a bad signature and leaves the order unpaid', async () => {
    const res = await request(ctx.app)
      .post('/api/payments/verify')
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: 'pay_ok1',
        razorpay_signature: hmacSha256Hex(`${orderId}|pay_ok1`, 'wrong_secret'),
      });
    expect(res.status).toBe(400);
    expect(res.body.verified).toBe(false);
    expect((await ctx.store.getOrder(orderId))?.status).toBe('created');
  });

  it('rejects orders this server never created', async () => {
    const res = await request(ctx.app)
      .post('/api/payments/verify')
      .send({
        razorpay_order_id: 'order_unknown',
        razorpay_payment_id: 'pay_ok1',
        razorpay_signature: hmacSha256Hex('order_unknown|pay_ok1', KEY_SECRET),
      });
    expect(res.status).toBe(404);
  });
});

describe('POST /api/webhooks/razorpay', () => {
  let ctx: ReturnType<typeof setup>;
  let orderId: string;

  beforeEach(async () => {
    ctx = setup();
    orderId = (await request(ctx.app).post('/api/orders').send({ productId: 'coffee' })).body.orderId;
  });

  it('rejects an invalid signature', async () => {
    const res = await sendWebhook(ctx.app, paymentEvent('payment.captured', orderId, 4900), 'evt_1', 'wrong');
    expect(res.status).toBe(400);
    expect((await ctx.store.getOrder(orderId))?.status).toBe('created');
  });

  it('confirms payment.captured and processes a duplicate delivery only once', async () => {
    const first = await sendWebhook(ctx.app, paymentEvent('payment.captured', orderId, 4900), 'evt_dup');
    expect(first.body.status).toBe('processed');
    const order = await ctx.store.getOrder(orderId);
    expect(order?.status).toBe('paid');
    expect(order?.webhookConfirmedAt).toBeInstanceOf(Date);

    const second = await sendWebhook(ctx.app, paymentEvent('payment.captured', orderId, 4900), 'evt_dup');
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('duplicate');
  });

  it('does not downgrade a paid order when payment.failed arrives late', async () => {
    await sendWebhook(ctx.app, paymentEvent('payment.captured', orderId, 4900), 'evt_a');
    await sendWebhook(ctx.app, paymentEvent('payment.failed', orderId, 4900, { error_description: 'late' }), 'evt_b');
    expect((await ctx.store.getOrder(orderId))?.status).toBe('paid');
  });

  it('records payment.failed with its reason', async () => {
    await sendWebhook(
      ctx.app,
      paymentEvent('payment.failed', orderId, 4900, { error_description: 'Payment was declined' }),
      'evt_f',
    );
    const order = await ctx.store.getOrder(orderId);
    expect(order?.status).toBe('failed');
    expect(order?.failureReason).toBe('Payment was declined');
  });

  it('does not mark an order paid when the captured amount does not match', async () => {
    await sendWebhook(ctx.app, paymentEvent('payment.captured', orderId, 100), 'evt_m');
    expect((await ctx.store.getOrder(orderId))?.status).toBe('created');
  });

  it('answers 503 when no webhook secret is configured', async () => {
    const app = createApp({
      config: loadConfig({ RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 'y' }),
      store: new MemoryStore(),
      logger: silent,
    });
    const res = await sendWebhook(app, paymentEvent('payment.captured', 'order_x', 1), 'evt_z');
    expect(res.status).toBe(503);
  });
});
