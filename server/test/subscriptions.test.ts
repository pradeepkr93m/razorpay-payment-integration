import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { planError, proPlan } from '../src/catalog.js';
import { loadConfig } from '../src/config.js';
import { GatewayError, type CreateSubscriptionParams, type PaymentGateway } from '../src/gateway.js';
import { hmacSha256Hex, verifySubscriptionSignature } from '../src/signature.js';
import { MemoryStore } from '../src/store/index.js';
import { hasAccess } from '../src/subscriptions.js';

const KEY_SECRET = 'unit_test_key_secret';
const WEBHOOK_SECRET = 'unit_test_webhook_secret';
const silent = { info() {}, warn() {}, error() {} };
const env = {
  RAZORPAY_KEY_ID: 'rzp_test_unitTestKey01',
  RAZORPAY_KEY_SECRET: KEY_SECRET,
  RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
  RAZORPAY_PLAN_ID: 'plan_unitTest01',
};
const SUB = 'sub_unitTest01';
const T0 = 1_800_000_000;

function setup(overrides: Partial<PaymentGateway> = {}, envOverrides: Record<string, string> = {}) {
  const sent: CreateSubscriptionParams[] = [];
  const unused = async () => {
    throw new Error('not used here');
  };
  const gateway: PaymentGateway = {
    createOrder: unused,
    fetchOrderPayments: unused,
    createPlan: unused,
    async createSubscription(params) {
      sent.push(params);
      return { subscriptionId: SUB, status: 'created', shortUrl: 'https://rzp.io/i/test', totalCount: params.totalCount };
    },
    ...overrides,
  };
  const store = new MemoryStore();
  const app = createApp({ config: loadConfig({ ...env, ...envOverrides }), store, gateway, logger: silent });
  const create = (body: object = {}) => request(app).post('/api/create-subscription').send(body);

  let seq = 0;
  /** Sends a signed subscription webhook with its own event id. */
  const webhook = (event: string, at: number, entity: object = {}, payment?: object) => {
    seq += 1;
    const raw = JSON.stringify({
      event,
      created_at: at,
      payload: {
        subscription: { entity: { id: SUB, ...entity } },
        ...(payment && { payment: { entity: payment } }),
      },
    });
    return request(app)
      .post('/api/webhooks/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-event-id', `evt_${seq}`)
      .set('x-razorpay-signature', hmacSha256Hex(raw, WEBHOOK_SECRET))
      .send(raw);
  };
  return { app, store, sent, create, webhook };
}

const charge = (id: string) => ({ id, amount: 49900, currency: 'INR' });

describe('verifySubscriptionSignature', () => {
  const input = { paymentId: 'pay_1', subscriptionId: SUB, keySecret: KEY_SECRET };

  it('signs payment id first, then subscription id', () => {
    const right = hmacSha256Hex(`pay_1|${SUB}`, KEY_SECRET);
    const swapped = hmacSha256Hex(`${SUB}|pay_1`, KEY_SECRET);
    expect(verifySubscriptionSignature({ ...input, signature: right })).toBe(true);
    expect(verifySubscriptionSignature({ ...input, signature: swapped })).toBe(false);
  });
});

describe('planError', () => {
  it('accepts the plan on sale and rejects bad values', () => {
    expect(planError(proPlan)).toBeNull();
    expect(planError({ ...proPlan, amount: 99 })).toMatch(/amount/);
    expect(planError({ ...proPlan, interval: 0 })).toMatch(/interval/);
    expect(planError({ ...proPlan, period: 'hourly' as 'daily' })).toMatch(/period/);
  });
});

describe('POST /api/create-subscription', () => {
  it('uses the configured plan and ignores one sent by the client', async () => {
    const { create, sent, store } = setup();
    const res = await create({ planId: 'plan_cheaper' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: SUB, short_url: 'https://rzp.io/i/test', status: 'created' });
    expect(sent[0]).toMatchObject({ planId: 'plan_unitTest01', totalCount: 12 });
    expect((await store.getSubscription(SUB))?.status).toBe('created');
  });

  it.each([
    [{ totalCount: 0 }, /totalCount/],
    [{ startAt: 1000 }, /startAt/],
    [{ expireBy: 1000 }, /expireBy/],
    [{ startAt: 4_000_000_000, expireBy: 3_900_000_000 }, /expireBy/],
  ])('rejects %j', async (body, message) => {
    const { create, sent } = setup();
    const res = await create(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(message);
    expect(sent).toHaveLength(0);
  });

  it('answers 500 without a plan id, or when Razorpay does not know it', async () => {
    const missing = await setup({}, { RAZORPAY_PLAN_ID: '' }).create();
    expect(missing.status).toBe(500);

    const unknown = await setup({
      createSubscription: async () => {
        throw new GatewayError('invalid_plan', 'plan_unitTest01 is not a valid id');
      },
    }).create();
    expect(unknown.status).toBe(500);
    expect(unknown.body.error).toBe('payment provider misconfigured');
  });
});

describe('POST /api/verify-subscription', () => {
  const body = (secret = KEY_SECRET) => ({
    razorpay_payment_id: 'pay_auth',
    razorpay_subscription_id: SUB,
    razorpay_signature: hmacSha256Hex(`pay_auth|${SUB}`, secret),
  });

  it('marks the subscription authenticated, not active, and gives no access yet', async () => {
    const { app, create } = setup();
    await create();
    const res = await request(app).post('/api/verify-subscription').send(body());
    expect(res.status).toBe(200);
    expect(res.body.subscription).toMatchObject({ status: 'authenticated', hasAccess: false, verified: true });
  });

  it('keeps it active when the webhook came first', async () => {
    const { app, create, webhook } = setup();
    await create();
    await webhook('subscription.activated', T0);
    const res = await request(app).post('/api/verify-subscription').send(body());
    expect(res.body.subscription.status).toBe('active');
  });

  it('rejects a bad signature, missing fields and unknown subscriptions', async () => {
    const { app, create, store } = setup();
    expect((await request(app).post('/api/verify-subscription').send(body())).status).toBe(404);
    await create();
    expect((await request(app).post('/api/verify-subscription').send(body('wrong'))).status).toBe(400);
    expect((await request(app).post('/api/verify-subscription').send({})).status).toBe(400);
    expect((await store.getSubscription(SUB))?.status).toBe('created');
  });
});

describe('subscription webhooks', () => {
  let ctx: ReturnType<typeof setup>;
  const current = async () => (await ctx.store.getSubscription(SUB))!;

  beforeEach(async () => {
    ctx = setup();
    await ctx.create();
  });

  it('records each monthly charge once, even under a new event id', async () => {
    await ctx.webhook('subscription.charged', T0, { paid_count: 1, current_end: T0 + 100 }, charge('pay_1'));
    await ctx.webhook('subscription.charged', T0, { paid_count: 1, current_end: T0 + 100 }, charge('pay_1'));
    expect(await current()).toMatchObject({ status: 'active', paidCount: 1, currentEnd: T0 + 100 });

    await ctx.webhook('subscription.charged', T0 + 100, { paid_count: 2, current_end: T0 + 200 }, charge('pay_2'));
    const sub = await current();
    expect(sub).toMatchObject({ paidCount: 2, currentEnd: T0 + 200 });
    expect(sub.charges.map((c) => c.paymentId)).toEqual(['pay_1', 'pay_2']);
  });

  it('handles events of the same second in the wrong order', async () => {
    await ctx.webhook('subscription.activated', T0);
    await ctx.webhook('subscription.authenticated', T0);
    expect((await current()).status).toBe('active');
  });

  it('keeps access while a charge is retried and removes it when halted', async () => {
    await ctx.webhook('subscription.activated', T0);
    await ctx.webhook('subscription.pending', T0 + 10);
    expect(hasAccess(await current())).toBe(true);
    await ctx.webhook('subscription.halted', T0 + 20);
    expect(hasAccess(await current())).toBe(false);
  });

  it('recovers from pending in a later month as well', async () => {
    for (const month of [1, 2]) {
      await ctx.webhook('subscription.pending', T0 + month * 100);
      expect((await current()).status).toBe('pending');
      await ctx.webhook('subscription.charged', T0 + month * 100 + 1, {}, charge(`pay_m${month}`));
      expect((await current()).status).toBe('active');
    }
  });

  it('ignores a late event but still records its charge', async () => {
    await ctx.webhook('subscription.halted', T0 + 50);
    await ctx.webhook('subscription.charged', T0, { paid_count: 1 }, charge('pay_late'));
    expect(await current()).toMatchObject({ status: 'halted', paidCount: 1 });
  });

  it('never reopens a cancelled subscription', async () => {
    await ctx.webhook('subscription.cancelled', T0);
    await ctx.webhook('subscription.activated', T0 + 10);
    expect((await current()).status).toBe('cancelled');
  });

  it('keeps access to the end of the last paid cycle once completed', async () => {
    await ctx.webhook('subscription.completed', T0, { current_end: T0 + 100 });
    expect(hasAccess(await current(), T0 + 50)).toBe(true);
    expect(hasAccess(await current(), T0 + 150)).toBe(false);
  });

  it('acknowledges unknown events', async () => {
    expect((await ctx.webhook('subscription.something_new', T0)).status).toBe(200);
  });
});
