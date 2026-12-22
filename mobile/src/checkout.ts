import { Platform } from 'react-native';
import RazorpayCheckout from 'react-native-razorpay';
import type { CheckoutSuccess, CreatedOrder } from './api';

export type CheckoutFailureKind = 'cancelled' | 'network' | 'tls' | 'invalid_options' | 'failed';

export type CheckoutResult =
  | { ok: true; payload: CheckoutSuccess }
  | { ok: false; kind: CheckoutFailureKind; code: number; description: string; paymentId?: string };

/**
 * The bridge passes each native SDK's code through unchanged, and the same
 * number means different things: 0 is a network error on iOS but a cancelled
 * payment on Android.
 *
 * iOS values are in Razorpay's iOS docs. Its Android docs name the constants
 * (Checkout.PAYMENT_CANCELED and so on) without their values; these are the
 * values in the Android SDK. Check them against the logged code when upgrading.
 */
const CODES: Record<number, CheckoutFailureKind> =
  Platform.OS === 'ios'
    ? { 0: 'network', 1: 'invalid_options', 2: 'cancelled' }
    : { 0: 'cancelled', 2: 'network', 3: 'invalid_options', 6: 'tls' };

interface ErrorDetails {
  description?: string;
  reason?: string;
  metadata?: { payment_id?: string };
}

/** `description` is sometimes a JSON string holding the full error: { error: { description, reason, … } }. */
function readDetails(raw: Record<string, unknown>): ErrorDetails {
  const outer = raw as ErrorDetails;
  if (typeof raw.description !== 'string') return { ...outer, description: undefined };
  try {
    const parsed = JSON.parse(raw.description) as { error?: ErrorDetails } | null;
    if (parsed?.error) return { ...outer, ...parsed.error };
  } catch {
    /* plain text */
  }
  return outer;
}

export function toFailure(err: unknown): Extract<CheckoutResult, { ok: false }> {
  const raw = (typeof err === 'object' && err !== null ? err : {}) as Record<string, unknown>;
  const details = readDetails(raw);
  const code = Number(raw.code);
  const paymentId = details.metadata?.payment_id;

  let kind: CheckoutFailureKind = CODES[code] ?? 'failed';
  if (details.reason === 'payment_cancelled') kind = 'cancelled';
  // Checkout got as far as creating a payment, so the options were valid.
  else if (kind === 'invalid_options' && paymentId) kind = 'failed';

  return { ok: false, kind, code, description: details.description || 'The payment did not go through.', paymentId };
}

function isSuccess(data: unknown): data is CheckoutSuccess {
  const d = (data ?? {}) as Partial<Record<keyof CheckoutSuccess, unknown>>;
  return [d.razorpay_payment_id, d.razorpay_order_id, d.razorpay_signature].every((v) => typeof v === 'string' && v);
}

/**
 * Opens Razorpay's native checkout. A success here is only the device's word:
 * the caller must have the server verify the payload before showing it as paid.
 */
export async function openCheckout(order: CreatedOrder): Promise<CheckoutResult> {
  let data: unknown;
  try {
    data = await RazorpayCheckout.open({
      key: order.keyId,
      order_id: order.orderId,
      amount: String(order.amount), // smallest currency unit
      currency: order.currency,
      name: order.merchantName,
      description: order.description,
      notes: { order_id: order.receipt },
      theme: { color: '#155eef' },
      // Surface the first failure in our own UI instead of retrying inside Checkout.
      retry: { enabled: false },
    });
  } catch (err) {
    const failure = toFailure(err);
    if (failure.kind === 'invalid_options') {
      console.error(`[razorpay] integration defect, check the checkout options (code ${failure.code}): ${failure.description}`);
    } else {
      console.warn(`[razorpay] ${failure.kind} (code ${failure.code}): ${failure.description}`);
    }
    return failure;
  }

  if (!isSuccess(data)) {
    console.error('[razorpay] success callback is missing the payment id, order id or signature');
    return {
      ok: false,
      kind: 'failed',
      code: NaN,
      description: 'Razorpay did not return the details needed to confirm this payment.',
    };
  }
  const { razorpay_payment_id, razorpay_order_id, razorpay_signature } = data;
  return { ok: true, payload: { razorpay_payment_id, razorpay_order_id, razorpay_signature } };
}
