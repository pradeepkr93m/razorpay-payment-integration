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

export interface Store {
  readonly kind: 'memory' | 'mongodb';
  createOrder(order: OrderRecord): Promise<void>;
  getOrder(orderId: string): Promise<OrderRecord | null>;
  updateOrder(orderId: string, patch: Partial<Omit<OrderRecord, 'orderId'>>): Promise<OrderRecord | null>;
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
