// 3-digit code added on top of a top-up amount so the incoming bank transfer
// can be matched to the order (100.000 → 100.123). Sequential with the order
// number (0–999), then stored on the TopUpOrder row (the backend probes forward
// with nextKodeUnik while another open top-up already uses the same total).
// The agent is credited the full transfer, kode unik included.
export function kodeUnikBase(orderNumber: number): number {
  return Math.abs(Math.trunc(orderNumber)) % 1000;
}

export function nextKodeUnik(code: number): number {
  return code >= 999 ? 0 : code + 1;
}

// QRIS: the top-up is paid to a static QRIS (no amount inside the code), so the
// agent still types the exact total with the kode unik. QRIS has no admin fee
// (meeting 5 Dec 2026); the largest QRIS top-up is StoreConfig.qrisMaxAmount.
// Each static QRIS takes at most QRIS_MONTHLY_LIMIT a month.
export const QRIS_MONTHLY_LIMIT = 20_000_000;
