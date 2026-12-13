export function extractProviderFeeCents(paymentData: unknown): number | null {
  if (!paymentData || typeof paymentData !== 'object') return null;
  const details = (paymentData as { fee_details?: unknown }).fee_details;
  if (!Array.isArray(details)) return null;
  let cents = 0;
  for (const detail of details) {
    if (!detail || typeof detail !== 'object') return null;
    const amount = Number((detail as { amount?: unknown }).amount);
    if (!Number.isFinite(amount) || amount < 0) return null;
    cents += Math.round(amount * 100);
  }
  return cents;
}
