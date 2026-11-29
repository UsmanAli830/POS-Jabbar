/**
 * Cost of goods for one sale line.
 *
 * New sales store the unit cost on the line at the time of sale (so profit
 * does not change when product prices change later). Older lines have no
 * stored cost: use the product's current cost, per carton for carton lines.
 */
export function lineCost(d: {
  qty?: number | null;
  costPrice?: number | null;
  unitType?: string | null;
  productRec?: { costPrice?: number | null; cartonCostPrice?: number | null; pcsPerCarton?: number | null } | null;
}): number {
  const qty = Number(d.qty || 0);
  if (d.costPrice && d.costPrice > 0) return qty * d.costPrice;
  const p = d.productRec;
  if (!p) return 0;
  if (d.unitType === 'CARTON') {
    const perCarton = Number(p.cartonCostPrice || 0) || Number(p.costPrice || 0) * Math.max(1, Number(p.pcsPerCarton || 1));
    return qty * perCarton;
  }
  return qty * Number(p.costPrice || 0);
}
