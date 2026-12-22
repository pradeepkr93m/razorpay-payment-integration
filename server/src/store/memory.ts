import type { OrderRecord, Store, SubscriptionCharge, SubscriptionRecord, SubscriptionStatus } from './types.js';

export class MemoryStore implements Store {
  readonly kind = 'memory' as const;
  private orders = new Map<string, OrderRecord>();
  private subscriptions = new Map<string, SubscriptionRecord>();
  private events = new Set<string>();

  async createOrder(order: OrderRecord): Promise<void> {
    this.orders.set(order.orderId, { ...order });
  }

  async getOrder(orderId: string): Promise<OrderRecord | null> {
    const order = this.orders.get(orderId);
    return order ? { ...order } : null;
  }

  async updateOrder(orderId: string, patch: Partial<Omit<OrderRecord, 'orderId'>>): Promise<OrderRecord | null> {
    const order = this.orders.get(orderId);
    if (!order) return null;
    const next = { ...order, ...patch, updatedAt: new Date() };
    this.orders.set(orderId, next);
    return { ...next };
  }

  async createSubscription(subscription: SubscriptionRecord): Promise<void> {
    this.subscriptions.set(subscription.subscriptionId, structuredClone(subscription));
  }

  async getSubscription(subscriptionId: string): Promise<SubscriptionRecord | null> {
    const sub = this.subscriptions.get(subscriptionId);
    return sub ? structuredClone(sub) : null;
  }

  async updateSubscription(
    subscriptionId: string,
    patch: Partial<Omit<SubscriptionRecord, 'subscriptionId' | 'charges' | 'paidCount'>>,
    expectedStatus?: SubscriptionStatus,
  ): Promise<SubscriptionRecord | null> {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub || (expectedStatus && sub.status !== expectedStatus)) return null;
    const next = { ...sub, ...patch, updatedAt: new Date() };
    this.subscriptions.set(subscriptionId, next);
    return structuredClone(next);
  }

  async recordCharge(subscriptionId: string, charge: SubscriptionCharge, paidCount?: number): Promise<boolean> {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub || sub.charges.some((c) => c.paymentId === charge.paymentId)) return false;
    this.subscriptions.set(subscriptionId, {
      ...sub,
      charges: [...sub.charges, { ...charge }],
      paidCount: paidCount === undefined ? sub.paidCount + 1 : Math.max(sub.paidCount, paidCount),
      updatedAt: new Date(),
    });
    return true;
  }

  async claimEvent(eventId: string): Promise<boolean> {
    if (this.events.has(eventId)) return false;
    this.events.add(eventId);
    return true;
  }

  async releaseEvent(eventId: string): Promise<void> {
    this.events.delete(eventId);
  }

  async close(): Promise<void> {}
}
