export interface Product {
  id: string;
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
}

export interface CreatedOrder {
  orderId: string;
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

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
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
};

export function formatAmount(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount / 100);
}
