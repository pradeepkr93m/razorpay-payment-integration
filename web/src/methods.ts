import type { DisplayConfig, Instrument } from './razorpay';

export type MethodId = 'card' | 'gpay' | 'applepay' | 'upi';
export type UpiFlow = 'intent' | 'qr' | 'collect';

export interface MethodInfo {
  id: MethodId;
  label: string;
  hint: string;
}

export const METHODS: MethodInfo[] = [
  { id: 'card', label: 'Card', hint: 'Visa, Mastercard, RuPay, Amex' },
  { id: 'gpay', label: 'Google Pay', hint: 'Google Pay via UPI' },
  { id: 'applepay', label: 'Apple Pay', hint: 'Safari with Apple Pay, live mode only' },
  { id: 'upi', label: 'UPI', hint: 'Any UPI app: intent, QR or UPI ID' },
];

export const UPI_FLOWS: Array<{ id: UpiFlow; label: string; hint: string }> = [
  { id: 'qr', label: 'QR code', hint: 'Scan with any UPI app' },
  { id: 'intent', label: 'UPI app', hint: 'Opens the app (Android mobile web)' },
  { id: 'collect', label: 'UPI ID', hint: 'Collect request to a VPA' },
];

function only(code: string, name: string, instruments: Instrument[]): DisplayConfig {
  return {
    display: {
      blocks: { [code]: { name, instruments } },
      sequence: [`block.${code}`],
      // Show only this block, so the customer lands on the method they picked.
      preferences: { show_default_blocks: false },
    },
  };
}

/**
 * Builds Checkout's `config.display` for the chosen method.
 * Returns undefined to let Razorpay show its default method list.
 */
export function displayConfigFor(method: MethodId, upiFlow: UpiFlow): DisplayConfig | undefined {
  switch (method) {
    case 'card':
      return only('card', 'Pay with card', [{ method: 'card' }]);
    case 'gpay':
      // On Razorpay, Google Pay is a UPI app: intent on Android mobile web,
      // QR (scanned in Google Pay) elsewhere.
      return only('gpay', 'Google Pay (UPI)', [{ method: 'upi', flows: ['intent', 'qr'], apps: ['google_pay'] }]);
    case 'upi':
      return only('upi', upiFlow === 'qr' ? 'Scan UPI QR' : upiFlow === 'intent' ? 'Pay with a UPI app' : 'Pay with UPI ID', [
        { method: 'upi', flows: [upiFlow] },
      ]);
    case 'applepay':
      // Razorpay documents no Apple Pay instrument for config.display: Checkout
      // shows Apple Pay by itself on eligible Safari devices once it is enabled
      // on the account. So open the default list rather than fake a block.
      return undefined;
  }
}

export function applePayAvailableOnDevice(): boolean {
  try {
    return Boolean(window.ApplePaySession?.canMakePayments());
  } catch {
    return false;
  }
}
