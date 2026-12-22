import { MemoryStore } from './memory.js';
import type { Store } from './types.js';

export async function createStore(mongodbUri?: string): Promise<Store> {
  if (!mongodbUri) return new MemoryStore();
  const { MongoStore } = await import('./mongo.js');
  return MongoStore.connect(mongodbUri);
}

export { MemoryStore };
export type {
  Store,
  OrderRecord,
  OrderStatus,
  SubscriptionCharge,
  SubscriptionRecord,
  SubscriptionStatus,
} from './types.js';
export { canTransition } from './types.js';
