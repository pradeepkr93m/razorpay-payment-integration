/** Minimal types for Razorpay Standard Checkout (checkout.js). */

export interface Instrument {
  method: 'card' | 'upi' | 'netbanking' | 'wallet' | 'app';
  flows?: Array<'collect' | 'intent' | 'qr'>;
  apps?: string[];
  networks?: string[];
  types?: Array<'credit' | 'debit' | 'prepaid'>;
  providers?: string[];
}

export interface DisplayConfig {
  display: {
    blocks?: Record<string, { name: string; instruments: Instrument[] }>;
    sequence?: string[];
    hide?: Array<{ method: string }>;
    preferences?: { show_default_blocks: boolean };
  };
}

export interface CheckoutFailure {
  error: {
    code: string;
    description: string;
    source?: string;
    step?: string;
    reason?: string;
    metadata?: { order_id?: string; payment_id?: string };
  };
}

export interface CheckoutOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description?: string;
  order_id: string;
  handler: (response: {
    razorpay_payment_id: string;
    razorpay_order_id: string;
    razorpay_signature: string;
  }) => void;
  prefill?: { name?: string; email?: string; contact?: string; method?: string };
  notes?: Record<string, string>;
  theme?: { color?: string };
  config?: DisplayConfig;
  retry?: { enabled: boolean; max_count?: number };
  modal?: { ondismiss?: () => void; escape?: boolean; confirm_close?: boolean };
}

/** For a subscription, the plan sets the amount. */
export interface SubscriptionCheckoutOptions
  extends Omit<CheckoutOptions, 'amount' | 'currency' | 'order_id' | 'handler' | 'config'> {
  subscription_id: string;
  handler: (response: {
    razorpay_payment_id: string;
    razorpay_subscription_id: string;
    razorpay_signature: string;
  }) => void;
}

export interface RazorpayConstructor {
  new (options: CheckoutOptions): RazorpayInstance;
  new (options: SubscriptionCheckoutOptions): RazorpayInstance;
}

export interface RazorpayInstance {
  open(): void;
  close(): void;
  on(event: 'payment.failed', cb: (response: CheckoutFailure) => void): void;
}

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
    ApplePaySession?: { canMakePayments(): boolean };
  }
}

const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
let loading: Promise<void> | null = null;

/** Loads checkout.js once, on demand, from Razorpay's CDN. */
export function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = CHECKOUT_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('Could not load Razorpay Checkout. Check your connection or ad blocker.'));
    };
    document.head.appendChild(script);
  });
  return loading;
}
