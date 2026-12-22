/**
 * Prices live on the server. The browser sends only a product id, so a
 * tampered request cannot change the amount charged.
 */
export interface Product {
  id: string;
  name: string;
  description: string;
  /** Amount in the smallest currency unit (paise). */
  amount: number;
  currency: 'INR';
}

export const products: readonly Product[] = [
  {
    id: 'coffee',
    name: 'Filter coffee',
    description: 'A small test purchase.',
    amount: 4900,
    currency: 'INR',
  },
  {
    id: 'ebook',
    name: 'Payments handbook (eBook)',
    description: 'A mid-sized order to try every method.',
    amount: 49900,
    currency: 'INR',
  },
  {
    id: 'workshop',
    name: 'PSP integration workshop',
    description: 'A larger ticket, useful for card and UPI limits.',
    amount: 249900,
    currency: 'INR',
  },
];

export function findProduct(id: string): Product | undefined {
  return products.find((p) => p.id === id);
}

const periods = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] as const;

export interface SubscriptionPlan {
  /** Stored in the Razorpay plan's notes to recognise it later. */
  key: string;
  name: string;
  description: string;
  /** Amount charged each cycle, in the smallest currency unit (paise). */
  amount: number;
  currency: 'INR';
  period: (typeof periods)[number];
  /** Number of periods between charges. */
  interval: number;
  /** Default number of billing cycles. */
  totalCount: number;
}

/**
 * The plan sold by this demo. Razorpay plans cannot be edited: after a price
 * change, create a new plan and update RAZORPAY_PLAN_ID.
 */
export const proPlan: SubscriptionPlan = {
  key: 'pro-monthly-v1',
  name: 'Pro plan',
  description: 'Billed every month for 12 months.',
  amount: 49900,
  currency: 'INR',
  period: 'monthly',
  interval: 1,
  totalCount: 12,
};

/** Returns what is wrong with a plan, or null when Razorpay should accept it. */
export function planError(plan: SubscriptionPlan): string | null {
  if (!Number.isInteger(plan.amount) || plan.amount < 100) return 'amount must be an integer of at least 100';
  if (!periods.includes(plan.period)) return `period must be one of ${periods.join(', ')}`;
  if (!Number.isInteger(plan.interval) || plan.interval < 1) return 'interval must be an integer of at least 1';
  return null;
}
