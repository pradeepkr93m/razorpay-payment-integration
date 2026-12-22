export type OrderStatus = 'created' | 'attempted' | 'paid' | 'failed';

export interface OrderRecord {
  orderId: string;
  receipt: string;
  productId: string;
  amount: number;
  currency: string;
  status: OrderStatus;
  paymentId?: string;
  method?: string;
  failureReason?: string;
  /** Set when the browser's checkout signature was verified. */
  verifiedAt?: Date;
  /** Set when a signed payment.captured / order.paid webhook confirmed the payment. */
  webhookConfirmedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type SubscriptionStatus =
  | 'created'
  | 'authenticated'
  | 'active'
  | 'pending'
  | 'halted'
  | 'paused'
  | 'cancelled'
  | 'completed'
  | 'expired';

export interface SubscriptionCharge {
  paymentId: string;
  amount: number;
  currency: string;
  /** Unix seconds. */
  chargedAt: number;
}

/** Times without a Date type are Unix seconds, as Razorpay sends them. */
export interface SubscriptionRecord {
  subscriptionId: string;
  planId: string;
  status: SubscriptionStatus;
  shortUrl: string;
  quantity: number;
  customerNotify: boolean;
  totalCount: number;
  paidCount: number;
  startAt?: number;
  endAt?: number;
  currentStart?: number;
  currentEnd?: number;
  /** Next planned charge; null when there is none. */
  chargeAt?: number | null;
  charges: SubscriptionCharge[];
  /** Payment that authorised the mandate. */
  authPaymentId?: string;
  /** Set when the checkout signature was verified. */
  verifiedAt?: Date;
  /** Time of the newest webhook applied; older ones do not change the status. */
  lastEventAt: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface Store {
  readonly kind: 'memory' | 'mongodb';
  createOrder(order: OrderRecord): Promise<void>;
  getOrder(orderId: string): Promise<OrderRecord | null>;
  updateOrder(orderId: string, patch: Partial<Omit<OrderRecord, 'orderId'>>): Promise<OrderRecord | null>;
  createSubscription(subscription: SubscriptionRecord): Promise<void>;
  getSubscription(subscriptionId: string): Promise<SubscriptionRecord | null>;
  /** With `expectedStatus`, writes only if the status is still that one, else returns null. */
  updateSubscription(
    subscriptionId: string,
    patch: Partial<Omit<SubscriptionRecord, 'subscriptionId' | 'charges' | 'paidCount'>>,
    expectedStatus?: SubscriptionStatus,
  ): Promise<SubscriptionRecord | null>;
  /**
   * Adds a charge once per payment id. Returns false if it was already recorded
   * or the subscription is unknown. `paidCount` is Razorpay's total, if sent.
   */
  recordCharge(subscriptionId: string, charge: SubscriptionCharge, paidCount?: number): Promise<boolean>;
  /** Records a webhook event id. Returns false if it was already recorded (duplicate delivery). */
  claimEvent(eventId: string, eventType: string): Promise<boolean>;
  /** Forgets an event id so Razorpay's retry can be processed after a failure. */
  releaseEvent(eventId: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * Webhooks can arrive out of order and more than once, so status only moves
 * forward. `paid` is terminal; `failed` may still become `paid` because a
 * customer can retry on the same order.
 */
const rank: Record<OrderStatus, number> = { created: 0, attempted: 1, failed: 2, paid: 3 };

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  if (from === 'paid') return false;
  return rank[to] >= rank[from] || (from === 'failed' && to === 'attempted');
}
