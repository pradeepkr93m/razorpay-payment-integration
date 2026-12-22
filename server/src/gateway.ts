import Razorpay from 'razorpay';
import type { SubscriptionPlan } from './catalog.js';
import type { SubscriptionStatus } from './store/types.js';

export interface CreateOrderParams {
  amount: number;
  currency: string;
  receipt: string;
  notes?: Record<string, string>;
}

export interface GatewayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
}

export interface GatewayPayment {
  id: string;
  status: string;
  method: string | null;
  amount: number;
  currency: string;
  errorDescription: string | null;
}

export interface CreateSubscriptionParams {
  planId: string;
  /** Number of billing cycles. */
  totalCount: number;
  /** Unix seconds. Without it, the first cycle is charged on authentication. */
  startAt?: number;
  /** Unix seconds after which the customer can no longer authenticate. */
  expireBy?: number;
  notes?: Record<string, string>;
}

export interface GatewaySubscription {
  subscriptionId: string;
  status: SubscriptionStatus;
  /** Razorpay-hosted page where the customer authorises the mandate. */
  shortUrl: string;
  totalCount: number;
  startAt?: number;
  endAt?: number;
  chargeAt?: number | null;
}

/** The slice of Razorpay this app needs; tests swap in a fake. */
export interface PaymentGateway {
  createOrder(params: CreateOrderParams): Promise<GatewayOrder>;
  fetchOrderPayments(orderId: string): Promise<GatewayPayment[]>;
  /** Returns the new plan's id. */
  createPlan(plan: SubscriptionPlan): Promise<string>;
  createSubscription(params: CreateSubscriptionParams): Promise<GatewaySubscription>;
}

export type GatewayErrorKind =
  /** Razorpay 400: the request was invalid; `message` is its description. */
  | 'bad_request'
  /** Razorpay 401: wrong key id or secret. */
  | 'misconfigured'
  /** Razorpay does not know the configured plan id. */
  | 'invalid_plan'
  /** Timeout, network failure, 429 or 5xx. */
  | 'unavailable'
  /** Razorpay answered, but not with the shape this app relies on. */
  | 'invalid_response'
  /** Any other 4xx. */
  | 'rejected';

export class GatewayError extends Error {
  constructor(
    readonly kind: GatewayErrorKind,
    message: string,
    readonly code?: string,
    /** Whether the same call may succeed if repeated. Never true for a 4xx. */
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

/** Turns whatever the SDK threw into a GatewayError. */
export function toGatewayError(err: unknown): GatewayError {
  if (err instanceof GatewayError) return err;

  const { statusCode, error } = (err ?? {}) as {
    statusCode?: number | string;
    error?: { code?: string; description?: string };
  };
  const status = Number(statusCode);
  const description = error?.description;
  const code = error?.code;

  // The SDK throws { statusCode, error } only when Razorpay answered. With no
  // response (DNS, connection reset) it throws a TypeError without a status.
  if (!Number.isFinite(status)) return new GatewayError('unavailable', 'No response from Razorpay', code, true);
  if (status >= 500) return new GatewayError('unavailable', description ?? `Razorpay answered ${status}`, code, true);
  if (status === 429) return new GatewayError('unavailable', description ?? 'Razorpay rate limit reached', code);
  if (status === 401) return new GatewayError('misconfigured', description ?? 'Authentication failed', code);
  if (status === 400) return new GatewayError('bad_request', description ?? 'Invalid payment request', code);
  return new GatewayError('rejected', description ?? `Razorpay answered ${status}`, code);
}

export interface RetryOptions {
  /** Extra attempts after the first one. */
  retries?: number;
  /** First backoff delay; doubles on each retry. */
  baseDelayMs?: number;
  /** Limit per attempt. The SDK itself sets no timeout. */
  timeoutMs?: number;
}

/**
 * Runs a Razorpay call with a per-attempt timeout and bounded exponential
 * backoff. Only timeouts, network failures and 5xx are retried. A timed-out
 * create may still have reached Razorpay, which leaves an unused, unpaid order
 * behind and never a second charge.
 */
export async function callWithRetry<T>(
  operation: () => Promise<T>,
  { retries = 2, baseDelayMs = 300, timeoutMs = 8000 }: RetryOptions = {},
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new GatewayError('unavailable', 'Razorpay request timed out', 'TIMEOUT', true)),
          timeoutMs,
        );
      });
      return await Promise.race([operation(), timeout]);
    } catch (err) {
      const failure = toGatewayError(err);
      if (!failure.retryable || attempt >= retries) throw failure;
    } finally {
      clearTimeout(timer);
    }
    await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** attempt));
  }
}

export function createRazorpayGateway(keyId: string, keySecret: string): PaymentGateway {
  const client = new Razorpay({ key_id: keyId, key_secret: keySecret });
  return {
    async createOrder(params) {
      const order = await callWithRetry(() => client.orders.create(params));
      if (!order?.id) {
        throw new GatewayError('invalid_response', 'Create-order response has no order id');
      }
      return {
        id: order.id,
        amount: Number(order.amount),
        currency: order.currency,
        receipt: order.receipt ?? params.receipt,
        status: order.status,
      };
    },

    async fetchOrderPayments(orderId) {
      const response = await callWithRetry(() => client.orders.fetchPayments(orderId));
      if (!Array.isArray(response?.items)) {
        throw new GatewayError('invalid_response', 'Order payments response has no items');
      }
      // Copy only what is needed: the full entity includes customer contact details.
      return response.items.map((item) => {
        const payment = item as unknown as {
          id: string;
          status: string;
          method?: string | null;
          amount: number | string;
          currency: string;
          error_description?: string | null;
        };
        return {
          id: payment.id,
          status: payment.status,
          method: payment.method ?? null,
          amount: Number(payment.amount),
          currency: payment.currency,
          errorDescription: payment.error_description ?? null,
        };
      });
    },

    async createPlan(plan) {
      const body = {
        period: plan.period,
        interval: plan.interval,
        item: { name: plan.name, description: plan.description, amount: plan.amount, currency: plan.currency },
        notes: { internal_plan_key: plan.key },
      };
      // The API accepts "quarterly"; the SDK's types do not list it.
      const created = await callWithRetry(() => client.plans.create(body as Parameters<typeof client.plans.create>[0]));
      if (!created?.id) throw new GatewayError('invalid_response', 'Create-plan response has no plan id');
      return created.id;
    },

    async createSubscription(params) {
      const created = await callWithRetry(() =>
        client.subscriptions.create({
          plan_id: params.planId,
          total_count: params.totalCount,
          quantity: 1,
          customer_notify: true,
          ...(params.startAt !== undefined && { start_at: params.startAt }),
          ...(params.expireBy !== undefined && { expire_by: params.expireBy }),
          ...(params.notes && { notes: params.notes }),
        }),
      ).catch((err: unknown) => {
        const failure = toGatewayError(err);
        // The plan id is the only id sent, so an unknown id is a configuration fault.
        if (failure.kind === 'bad_request' && /not a valid id|id provided does not exist/i.test(failure.message)) {
          throw new GatewayError('invalid_plan', failure.message, failure.code);
        }
        throw failure;
      });
      if (!created?.id || !created.short_url || !created.status) {
        throw new GatewayError('invalid_response', 'Create-subscription response lacks id, short_url or status');
      }
      return {
        subscriptionId: created.id,
        status: created.status,
        shortUrl: created.short_url,
        totalCount: created.total_count ?? params.totalCount,
        startAt: created.start_at ?? undefined,
        endAt: created.end_at ?? undefined,
        chargeAt: created.charge_at ?? null,
      };
    },
  };
}
