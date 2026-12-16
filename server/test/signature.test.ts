import { describe, expect, it } from 'vitest';
import { hmacSha256Hex, verifyPaymentSignature, verifyWebhookSignature } from '../src/signature.js';

// Fixed vectors computed independently with:
//   printf 'order_IluGWxBm9U8zJ8|pay_IH4NVgf4Dreq1l' | openssl dgst -sha256 -hmac 'unit_test_secret_not_real'
const KEY_SECRET = 'unit_test_secret_not_real';
const ORDER_ID = 'order_IluGWxBm9U8zJ8';
const PAYMENT_ID = 'pay_IH4NVgf4Dreq1l';
const PAYMENT_SIGNATURE = 'cf6bb891db6aa52c9ee747a96085ee1cd06debb3778cb5024d25182ce2064a9f';

//   printf '{"event":"payment.captured","payload":{}}' | openssl dgst -sha256 -hmac 'whsec_unit_test_not_real'
const WEBHOOK_SECRET = 'whsec_unit_test_not_real';
const WEBHOOK_BODY = '{"event":"payment.captured","payload":{}}';
const WEBHOOK_SIGNATURE = '915c495196d26e6db0ea465ad2efa4e6f1a3f7094dccf6c85801f31afedc6c39';

describe('hmacSha256Hex', () => {
  it('matches an OpenSSL-computed vector', () => {
    expect(hmacSha256Hex(`${ORDER_ID}|${PAYMENT_ID}`, KEY_SECRET)).toBe(PAYMENT_SIGNATURE);
  });
});

describe('verifyPaymentSignature', () => {
  const valid = { orderId: ORDER_ID, paymentId: PAYMENT_ID, signature: PAYMENT_SIGNATURE, keySecret: KEY_SECRET };

  it('accepts the signature Razorpay would send', () => {
    expect(verifyPaymentSignature(valid)).toBe(true);
  });

  it('rejects a different payment id', () => {
    expect(verifyPaymentSignature({ ...valid, paymentId: 'pay_IH4NVgf4Dreq1m' })).toBe(false);
  });

  it('rejects a different order id (signature replayed onto another order)', () => {
    expect(verifyPaymentSignature({ ...valid, orderId: 'order_SomeOtherOrder1' })).toBe(false);
  });

  it('rejects the wrong secret', () => {
    expect(verifyPaymentSignature({ ...valid, keySecret: 'another_secret' })).toBe(false);
  });

  it('rejects a tampered signature of the same length', () => {
    const tampered = PAYMENT_SIGNATURE.slice(0, -1) + (PAYMENT_SIGNATURE.endsWith('f') ? 'e' : 'f');
    expect(verifyPaymentSignature({ ...valid, signature: tampered })).toBe(false);
  });

  it('rejects truncated or over-long signatures without throwing', () => {
    expect(verifyPaymentSignature({ ...valid, signature: PAYMENT_SIGNATURE.slice(0, 32) })).toBe(false);
    expect(verifyPaymentSignature({ ...valid, signature: `${PAYMENT_SIGNATURE}00` })).toBe(false);
  });

  it('rejects swapped separator order (payment|order)', () => {
    const swapped = hmacSha256Hex(`${PAYMENT_ID}|${ORDER_ID}`, KEY_SECRET);
    expect(verifyPaymentSignature({ ...valid, signature: swapped })).toBe(false);
  });

  it('rejects empty inputs, including an empty secret', () => {
    expect(verifyPaymentSignature({ ...valid, signature: '' })).toBe(false);
    expect(verifyPaymentSignature({ ...valid, orderId: '' })).toBe(false);
    expect(verifyPaymentSignature({ ...valid, paymentId: '' })).toBe(false);
    expect(verifyPaymentSignature({ ...valid, keySecret: '' })).toBe(false);
  });
});

describe('verifyWebhookSignature', () => {
  it('accepts the raw body with the right secret', () => {
    expect(verifyWebhookSignature(WEBHOOK_BODY, WEBHOOK_SIGNATURE, WEBHOOK_SECRET)).toBe(true);
    expect(verifyWebhookSignature(Buffer.from(WEBHOOK_BODY), WEBHOOK_SIGNATURE, WEBHOOK_SECRET)).toBe(true);
  });

  it('rejects a re-serialised body (whitespace changed)', () => {
    const reserialised = JSON.stringify(JSON.parse(WEBHOOK_BODY), null, 2);
    expect(verifyWebhookSignature(reserialised, WEBHOOK_SIGNATURE, WEBHOOK_SECRET)).toBe(false);
  });

  it('rejects a modified body', () => {
    const modified = WEBHOOK_BODY.replace('captured', 'failed');
    expect(verifyWebhookSignature(modified, WEBHOOK_SIGNATURE, WEBHOOK_SECRET)).toBe(false);
  });

  it('rejects when signed with the API key secret instead of the webhook secret', () => {
    expect(verifyWebhookSignature(WEBHOOK_BODY, WEBHOOK_SIGNATURE, KEY_SECRET)).toBe(false);
  });

  it('rejects a missing signature, missing secret or empty body', () => {
    expect(verifyWebhookSignature(WEBHOOK_BODY, undefined, WEBHOOK_SECRET)).toBe(false);
    expect(verifyWebhookSignature(WEBHOOK_BODY, WEBHOOK_SIGNATURE, '')).toBe(false);
    expect(verifyWebhookSignature('', WEBHOOK_SIGNATURE, WEBHOOK_SECRET)).toBe(false);
  });
});
