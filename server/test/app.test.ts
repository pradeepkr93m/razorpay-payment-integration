import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { GatewayError, type GatewayErrorKind, type PaymentGateway } from '../src/gateway.js';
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
  async fetchOrderPayments() {
    return [
      { id: 'pay_fake1', status: 'captured', method: 'card', amount: 4900, currency: 'INR', errorDescription: null },
    ];
  },
  async createPlan() {
    return 'plan_fake1';
  },
  async createSubscription(params) {
    return { subscriptionId: 'sub_fake1', status: 'created', shortUrl: 'https://rzp.io/i/x', totalCount: params.totalCount };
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

  it('answers 500 and logs only the variable name when a key is missing', async () => {
    const logged: string[] = [];
    const app = createApp({
      config: loadConfig({ RAZORPAY_KEY_SECRET: KEY_SECRET }),
      store: new MemoryStore(),
      logger: { ...silent, error: (...args: unknown[]) => void logged.push(args.join(' ')) },
    });
    const res = await request(app).post('/api/orders').send({ productId: 'coffee' });
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('payment provider misconfigured');
    expect(logged.join()).toContain('RAZORPAY_KEY_ID');
    expect(logged.join()).not.toContain(KEY_SECRET);
  });

  it.each<[GatewayErrorKind, number, RegExp]>([
    ['bad_request', 400, /^reason from Razorpay$/],
    ['misconfigured', 500, /^payment provider misconfigured$/],
    ['unavailable', 503, /unavailable/],
    ['invalid_response', 502, /could not process/],
    ['rejected', 502, /could not process/],
  ])('maps a %s gateway error to %i', async (kind, status, message) => {
    const gateway: PaymentGateway = {
      ...fakeGateway,
      createOrder: async () => {
        throw new GatewayError(kind, 'reason from Razorpay');
      },
    };
    const app = createApp({ config, store: new MemoryStore(), gateway, logger: silent });
    const res = await request(app).post('/api/orders').send({ productId: 'coffee' });
    expect(res.status).toBe(status);
    expect(res.body.error).toMatch(message);
  });

  it('answers 400 to malformed JSON', async () => {
    const { app } = setup();
    const res = await request(app).post('/api/orders').set('content-type', 'application/json').send('{oops');
    expect(res.status).toBe(400);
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

  it('accepts a repeated request but still rejects a tampered one once paid', async () => {
    const good = {
      razorpay_order_id: orderId,
      razorpay_payment_id: 'pay_ok1',
      razorpay_signature: hmacSha256Hex(`${orderId}|pay_ok1`, KEY_SECRET),
    };
    await request(ctx.app).post('/api/payments/verify').send(good);
    const first = await ctx.store.getOrder(orderId);

    const repeat = await request(ctx.app).post('/api/payments/verify').send(good);
    expect(repeat.status).toBe(200);
    expect(repeat.body.verified).toBe(true);
    expect(await ctx.store.getOrder(orderId)).toEqual(first);

    const tampered = await request(ctx.app)
      .post('/api/payments/verify')
      .send({ ...good, razorpay_signature: hmacSha256Hex(`${orderId}|pay_ok1`, 'wrong_secret') });
    expect(tampered.status).toBe(400);
  });

  it('rejects a request with a missing field', async () => {
    const res = await request(ctx.app).post('/api/payments/verify').send({ razorpay_order_id: orderId });
    expect(res.status).toBe(400);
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

describe('GET /api/order-status/:orderId', () => {
  it('returns the payments Razorpay reports without marking the order paid', async () => {
    const { app, store } = setup();
    const { orderId } = (await request(app).post('/api/orders').send({ productId: 'coffee' })).body;
    const res = await request(app).get(`/api/order-status/${orderId}`);
    expect(res.status).toBe(200);
    expect(res.body.payments).toHaveLength(1);
    expect(res.body.payments[0].status).toBe('captured');
    expect((await store.getOrder(orderId))?.status).toBe('created');
  });

  it('answers 404 for an order this server never created', async () => {
    const { app } = setup();
    expect((await request(app).get('/api/order-status/order_unknown')).status).toBe(404);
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

  it('answers 500 when no webhook secret is configured', async () => {
    const app = createApp({
      config: loadConfig({ RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 'y' }),
      store: new MemoryStore(),
      logger: silent,
    });
    const res = await sendWebhook(app, paymentEvent('payment.captured', 'order_x', 1), 'evt_z');
    expect(res.status).toBe(500);
  });
});
