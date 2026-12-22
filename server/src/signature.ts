import { createHmac, timingSafeEqual } from 'node:crypto';

export function hmacSha256Hex(payload: string | Buffer, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

/** Constant-time comparison of two hex strings. */
export function safeEqualHex(expected: string, received: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface PaymentSignatureInput {
  /** The order id your server created and stored, not the one echoed back by the browser. */
  orderId: string;
  paymentId: string;
  signature: string;
  keySecret: string;
}

/**
 * Checkout success callback check:
 * signature === HMAC_SHA256(`${order_id}|${razorpay_payment_id}`, key_secret)
 */
export function verifyPaymentSignature({ orderId, paymentId, signature, keySecret }: PaymentSignatureInput): boolean {
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  const expected = hmacSha256Hex(`${orderId}|${paymentId}`, keySecret);
  return safeEqualHex(expected, signature);
}

/**
 * Webhook check: X-Razorpay-Signature === HMAC_SHA256(raw request body, webhook_secret).
 * The body must be the exact bytes received; re-serialised JSON will not match.
 */
export function verifyWebhookSignature(
  rawBody: Buffer | string,
  signature: string | undefined,
  webhookSecret: string,
): boolean {
  if (!signature || !webhookSecret || rawBody.length === 0) return false;
  const expected = hmacSha256Hex(rawBody, webhookSecret);
  return safeEqualHex(expected, signature);
}

export interface SubscriptionSignatureInput {
  paymentId: string;
  /** The subscription id your server created and stored. */
  subscriptionId: string;
  signature: string;
  keySecret: string;
}

/**
 * Subscription checkout check. The payment id comes first, unlike for orders:
 * signature === HMAC_SHA256(`${razorpay_payment_id}|${subscription_id}`, key_secret)
 */
export function verifySubscriptionSignature({
  paymentId,
  subscriptionId,
  signature,
  keySecret,
}: SubscriptionSignatureInput): boolean {
  if (!paymentId || !subscriptionId || !signature || !keySecret) return false;
  const expected = hmacSha256Hex(`${paymentId}|${subscriptionId}`, keySecret);
  return safeEqualHex(expected, signature);
}
