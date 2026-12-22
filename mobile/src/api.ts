import { Platform } from 'react-native';

export interface Product {
  id: string;
  name: string;
  description: string;
  amount: number;
  currency: string;
}

export interface PublicConfig {
  configured: boolean;
  merchantName: string;
  products: Product[];
}

export interface CreatedOrder {
  orderId: string;
  /** The server's own reference for this order. */
  receipt: string;
  amount: number;
  currency: string;
  /** Public key id. Comes from the server so it can be rotated without an app release. */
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
}

export interface CheckoutSuccess {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

/**
 * EXPO_PUBLIC_API_URL is public: it is compiled into the app. The defaults reach
 * a server on this computer from the Android emulator and the iOS simulator. A
 * real phone needs the computer's LAN address.
 */
export const API_URL = (
  process.env.EXPO_PUBLIC_API_URL ?? (Platform.OS === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000')
).replace(/\/+$/, '');

/** Longer than the server's own retries against Razorpay (three attempts of 8 s plus backoff). */
const TIMEOUT_MS = 35_000;

export class ApiError extends Error {
  constructor(
    message: string,
    /** HTTP status, or undefined when the server could not be reached. */
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${API_URL}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const json: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError((json as { error?: string }).error ?? `Request failed (${res.status})`, res.status);
    }
    return json as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError('Could not reach the server. Check your connection.');
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  config: () => call<PublicConfig>('/api/config'),
  createOrder: (productId: string) => call<CreatedOrder>('/api/orders', { productId }),
  order: (orderId: string) => call<OrderView>(`/api/orders/${encodeURIComponent(orderId)}`),
  verify: (payload: CheckoutSuccess) =>
    call<{ verified: true; order: OrderView }>('/api/payments/verify', payload),
};

export function formatAmount(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount / 100);
}
