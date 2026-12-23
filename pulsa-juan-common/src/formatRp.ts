// Manual thousands separator: Hermes/Android Intl support is patchy, so no
// toLocaleString('id-ID').
export function formatNumberId(n: number): string {
  const rounded = Math.round(n);
  const sign = rounded < 0 ? '-' : '';
  const digits = Math.abs(rounded).toString();
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function formatRp(n: number): string {
  return 'Rp ' + formatNumberId(n);
}

/** "100.000" or "Rp 100.000" → 100000 */
export function parseRp(input: string): number {
  const digits = (input ?? '').replace(/[^\d]/g, '');
  return digits ? parseInt(digits, 10) : 0;
}

/**
 * Reads one price cell of an uploaded sheet as whole rupiah.
 * - A dot or comma before each group of three digits is a thousands separator: "12.500" and "12,500" are 12500.
 * - Decimals after an amount of 1000 or more are rounded: "12.500,00" and "12500.4" are 12500.
 * - Anything else is null, because the amount is unclear: "12.5" is what Excel saves when someone types 12.500.
 */
export function readRupiahCell(cell: string): number | null {
  const s = cell.trim().replace(/^(rp|idr)\.?/i, '').replace(/[.,]-+$/, '').replace(/\s/g, '');
  if (/^\d+$/.test(s)) return Number(s);
  if (/^[1-9]\d{0,2}([.,])\d{3}(\1\d{3})*$/.test(s)) return Number(s.replace(/[.,]/g, ''));
  const withDecimals = /^([1-9]\d{0,2}(?:\.\d{3})+),(\d+)$/.exec(s) ?? /^([1-9]\d{0,2}(?:,\d{3})+)\.(\d+)$/.exec(s) ?? /^([1-9]\d{3,})[.,](\d+)$/.exec(s);
  return withDecimals ? Math.round(Number(`${withDecimals[1].replace(/[.,]/g, '')}.${withDecimals[2]}`)) : null;
}
