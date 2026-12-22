/**
 * @fileoverview Author fees as amounts, each in its own currency.
 * @module services/journals/prices
 */

export interface Price {
  amount: number;
  currency: string;
}

/** The highest amount in each currency, in the order the currencies first appear. */
export function highestPrices(prices: readonly Price[]): Price[] {
  const highest = new Map<string, Price>();
  for (const price of prices) {
    const kept = highest.get(price.currency);
    if (!kept || price.amount > kept.amount) highest.set(price.currency, price);
  }
  return [...highest.values()];
}
