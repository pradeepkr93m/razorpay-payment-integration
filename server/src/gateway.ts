import Razorpay from 'razorpay';

export interface CreateOrderParams {
  amount: number;
  currency: string;
  receipt: string;
  notes?: Record<string, string>;
}

export interface GatewayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
}

/** The slice of Razorpay this app needs; tests swap in a fake. */
export interface PaymentGateway {
  createOrder(params: CreateOrderParams): Promise<GatewayOrder>;
}

export function createRazorpayGateway(keyId: string, keySecret: string): PaymentGateway {
  const client = new Razorpay({ key_id: keyId, key_secret: keySecret });
  return {
    async createOrder(params) {
      const order = await client.orders.create(params);
      return {
        id: order.id,
        amount: Number(order.amount),
        currency: order.currency,
        receipt: order.receipt ?? params.receipt,
        status: order.status,
      };
    },
  };
}
