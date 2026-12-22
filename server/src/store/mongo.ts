import { MongoClient, MongoServerError, type Collection } from 'mongodb';
import type { OrderRecord, Store, SubscriptionCharge, SubscriptionRecord, SubscriptionStatus } from './types.js';

interface EventDoc {
  _id: string;
  type: string;
  receivedAt: Date;
}

export class MongoStore implements Store {
  readonly kind = 'mongodb' as const;

  private constructor(
    private client: MongoClient,
    private orders: Collection<OrderRecord>,
    private events: Collection<EventDoc>,
    private subscriptions: Collection<SubscriptionRecord>,
  ) {}

  static async connect(uri: string): Promise<MongoStore> {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    const db = client.db();
    const orders = db.collection<OrderRecord>('orders');
    const events = db.collection<EventDoc>('webhook_events');
    const subscriptions = db.collection<SubscriptionRecord>('subscriptions');
    await subscriptions.createIndex({ subscriptionId: 1 }, { unique: true });
    await orders.createIndex({ orderId: 1 }, { unique: true });
    // Keep processed event ids for 30 days; Razorpay retries for at most 24h.
    await events.createIndex({ receivedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });
    return new MongoStore(client, orders, events, subscriptions);
  }

  async createOrder(order: OrderRecord): Promise<void> {
    await this.orders.insertOne({ ...order });
  }

  async getOrder(orderId: string): Promise<OrderRecord | null> {
    return this.orders.findOne({ orderId }, { projection: { _id: 0 } });
  }

  async updateOrder(orderId: string, patch: Partial<Omit<OrderRecord, 'orderId'>>): Promise<OrderRecord | null> {
    return this.orders.findOneAndUpdate(
      { orderId },
      { $set: { ...patch, updatedAt: new Date() } },
      { returnDocument: 'after', projection: { _id: 0 } },
    );
  }

  async createSubscription(subscription: SubscriptionRecord): Promise<void> {
    await this.subscriptions.insertOne({ ...subscription });
  }

  async getSubscription(subscriptionId: string): Promise<SubscriptionRecord | null> {
    return this.subscriptions.findOne({ subscriptionId }, { projection: { _id: 0 } });
  }

  async updateSubscription(
    subscriptionId: string,
    patch: Partial<Omit<SubscriptionRecord, 'subscriptionId' | 'charges' | 'paidCount'>>,
    expectedStatus?: SubscriptionStatus,
  ): Promise<SubscriptionRecord | null> {
    return this.subscriptions.findOneAndUpdate(
      { subscriptionId, ...(expectedStatus && { status: expectedStatus }) },
      { $set: { ...patch, updatedAt: new Date() } },
      { returnDocument: 'after', projection: { _id: 0 } },
    );
  }

  async recordCharge(subscriptionId: string, charge: SubscriptionCharge, paidCount?: number): Promise<boolean> {
    // The filter and the push are one atomic step, so a payment counts only once.
    const result = await this.subscriptions.updateOne(
      { subscriptionId, 'charges.paymentId': { $ne: charge.paymentId } },
      {
        $push: { charges: charge },
        $set: { updatedAt: new Date() },
        ...(paidCount === undefined ? { $inc: { paidCount: 1 } } : { $max: { paidCount } }),
      },
    );
    return result.modifiedCount === 1;
  }

  async claimEvent(eventId: string, eventType: string): Promise<boolean> {
    try {
      // The unique _id makes this atomic across concurrent deliveries and instances.
      await this.events.insertOne({ _id: eventId, type: eventType, receivedAt: new Date() });
      return true;
    } catch (err) {
      if (err instanceof MongoServerError && err.code === 11000) return false;
      throw err;
    }
  }

  async releaseEvent(eventId: string): Promise<void> {
    await this.events.deleteOne({ _id: eventId });
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}
