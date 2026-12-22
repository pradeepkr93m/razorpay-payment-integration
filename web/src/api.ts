export interface Product {
  id: string;
  name: string;
  description: string;
  amount: number;
  currency: string;
}

export interface SubscriptionPlan {
  name: string;
  description: string;
  amount: number;
  currency: string;
}

export interface PublicConfig {
  mode: 'test';
  configured: boolean;
  keyId: string | null;
  webhookConfigured: boolean;
  merchantName: string;
  store: 'memory' | 'mongodb';
  products: Product[];
  /** null until the server has a Razorpay plan id. */
  subscriptionPlan: SubscriptionPlan | null;
}

export interface CreatedOrder {
  orderId: string;
  /** The server's own reference for this order. */
  receipt: string;
  amount: number;
  currency: string;
  keyId: string;
  merchantName: string;
  description: string;
}

export interface OrderView {
  orderId: string;
  amount: number;
  currency: string;
  status: 'created' | 'attempted' | 'paid' | 'failed';
  paymentId: string | null;
  method: string | null;
  failureReason: string | null;
  verified: boolean;
  webhookConfirmed: boolean;
}

export interface CheckoutSuccess {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

export interface CreatedSubscription {
  id: string;
  short_url: string;
  status: string;
  keyId: string;
  merchantName: string;
  description: string;
}

export interface SubscriptionView {
  subscriptionId: string;
  status: string;
  hasAccess: boolean;
  verified: boolean;
  totalCount: number;
  paidCount: number;
  currentEnd: number | null;
  nextChargeAt: number | null;
}

export interface SubscriptionCheckoutSuccess {
  razorpay_payment_id: string;
  razorpay_subscription_id: string;
  razorpay_signature: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * For looking up an earlier attempt: null only when the server no longer knows
 * it. Any other error is passed on, because starting again could charge twice.
 */
export function nullIfGone(err: unknown): null {
  if (err instanceof ApiError && err.status === 404) return null;
  throw err;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((body as { error?: string }).error ?? `Request failed (${res.status})`, res.status);
  return body as T;
}

export const api = {
  config: () => call<PublicConfig>('/api/config'),
  createOrder: (productId: string) =>
    call<CreatedOrder>('/api/orders', { method: 'POST', body: JSON.stringify({ productId }) }),
  verify: (payload: CheckoutSuccess) =>
    call<{ verified: true; order: OrderView }>('/api/payments/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  order: (orderId: string) => call<OrderView>(`/api/orders/${encodeURIComponent(orderId)}`),
  createSubscription: () => call<CreatedSubscription>('/api/create-subscription', { method: 'POST', body: '{}' }),
  verifySubscription: (payload: SubscriptionCheckoutSuccess) =>
    call<{ verified: true; subscription: SubscriptionView }>('/api/verify-subscription', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  subscription: (id: string) => call<SubscriptionView>(`/api/subscriptions/${encodeURIComponent(id)}`),
};

export function formatAmount(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount / 100);
}
