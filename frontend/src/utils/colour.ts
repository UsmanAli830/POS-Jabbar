/** A small colour dot for a colour name (common names; anything else shows grey). */
export function colourSwatch(name?: string | null): string {
  if (!name) return 'transparent';
  const n = name.trim().toLowerCase();
  const known: Record<string, string> = {
    white: '#ffffff', black: '#111827', red: '#dc2626', blue: '#2563eb', green: '#16a34a', yellow: '#facc15',
    grey: '#9ca3af', gray: '#9ca3af', silver: '#cbd5e1', gold: '#d4a017', golden: '#d4a017', brown: '#92400e',
    orange: '#f97316', pink: '#ec4899', purple: '#9333ea', ivory: '#fffff0', cream: '#fffdd0', beige: '#f5f5dc',
    chrome: '#d1d5db', 'matt black': '#1f2937', 'rose gold': '#b76e79', maroon: '#7f1d1d', navy: '#1e3a8a', sky: '#38bdf8',
  };
  if (known[n]) return known[n];
  const hit = Object.keys(known).find(k => n.includes(k));
  if (hit) return known[hit];
  return CSS.supports('color', n) ? n : '#e5e7eb';
}

/** "Basin Mixer (White)" - product name with its colour, for lists and receipts. */
export function nameWithColour(p: { productName?: string; color?: { name?: string } | null; colorName?: string | null }): string {
  const c = p.color?.name || p.colorName;
  return c ? `${p.productName} (${c})` : (p.productName || '');
}
