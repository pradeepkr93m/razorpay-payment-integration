import type { OrderRecord, Store } from './types.js';

export class MemoryStore implements Store {
  readonly kind = 'memory' as const;
  private orders = new Map<string, OrderRecord>();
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
