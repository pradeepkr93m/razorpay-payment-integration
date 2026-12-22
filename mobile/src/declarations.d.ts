/// <reference types="expo/types" />

/** react-native-razorpay's package.json does not point to any types. These cover what this app uses. */
declare module 'react-native-razorpay' {
  export interface CheckoutOptions {
    key: string;
    amount: string;
    currency: string;
    order_id: string;
    name: string;
    description?: string;
    notes?: Record<string, string>;
    theme?: { color?: string };
    retry?: { enabled: boolean };
  }

  const RazorpayCheckout: {
    /** Resolves with the success payload; rejects with a plain object, not an Error. */
    open(options: CheckoutOptions): Promise<unknown>;
  };
  export default RazorpayCheckout;
}
