/** Tarifa de pago a cargo del comprador. Sin dependencias: lo usan el carrito y las pruebas de integración. */

export interface PaymentFee { pct: number; fixed_minor: number; tax_pct: number }

/**
 * Total a cobrar para que, después de la comisión de la pasarela, llegue `net` (centavos).
 * Misma fórmula que onetrue.fee_gross en la base (0018); el servidor fija la cifra final.
 *   comisión(T) = (pct·T + fijo)·(1 + IVA)  →  T = (neto + fijo·(1+IVA)) / (1 − pct·(1+IVA))
 * step: redondeo hacia arriba (100 = pesos enteros).
 */
export function feeGross(fee: PaymentFee | null | undefined, net: number, step = 1): number {
  if (!fee) return net;
  const t = 1 + fee.tax_pct / 100;
  const gross = (net + fee.fixed_minor * t) / (1 - (fee.pct / 100) * t);
  // −1e-9: que un resultado exacto no suba un escalón por error de coma flotante
  return Math.ceil(gross / step - 1e-9) * step;
}
