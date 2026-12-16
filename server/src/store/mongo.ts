import { MongoClient, MongoServerError, type Collection } from 'mongodb';
import type { OrderRecord, Store } from './types.js';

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
  ) {}

  static async connect(uri: string): Promise<MongoStore> {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    const db = client.db();
    const orders = db.collection<OrderRecord>('orders');
    const events = db.collection<EventDoc>('webhook_events');
    await orders.createIndex({ orderId: 1 }, { unique: true });
    // Keep processed event ids for 30 days; Razorpay retries for at most 24h.
    await events.createIndex({ receivedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });
    return new MongoStore(client, orders, events);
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
