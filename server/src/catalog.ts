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
