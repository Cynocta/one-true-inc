"use client";

/**
 * Carrito de la tienda: vive en el navegador (localStorage) y no aparta stock.
 * El stock se reserva recién al crear el pedido en el servidor.
 */
import { useSyncExternalStore } from "react";

export interface CartLine { sku: string; qty: number }

const KEY = "ot-cart-v1";
const MAX_LINES = 10;
const MAX_QTY = 4;
let lines: CartLine[] = [];
let loaded = false;
const listeners = new Set<() => void>();

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "[]");
    if (Array.isArray(raw)) lines = raw.filter((l) => typeof l?.sku === "string" && Number.isInteger(l?.qty) && l.qty > 0).slice(0, MAX_LINES);
  } catch { lines = []; }
}

function save(next: CartLine[]) {
  lines = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* modo privado: el carrito dura mientras la pestaña esté abierta */ }
  listeners.forEach((l) => l());
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => { if (e.key === KEY) { loaded = false; load(); listeners.forEach((l) => l()); } });
}

const subscribe = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); };
const snapshot = () => { load(); return lines; };
const EMPTY: CartLine[] = [];

export const cart = {
  add(sku: string, qty = 1, max = MAX_QTY) {
    load();
    const cur = lines.find((l) => l.sku === sku);
    if (cur) save(lines.map((l) => (l.sku === sku ? { ...l, qty: Math.min(max, l.qty + qty) } : l)));
    else if (lines.length < MAX_LINES) save([...lines, { sku, qty: Math.min(max, qty) }]);
  },
  set(sku: string, qty: number) {
    load();
    save(qty <= 0 ? lines.filter((l) => l.sku !== sku) : lines.map((l) => (l.sku === sku ? { ...l, qty } : l)));
  },
  remove(sku: string) { load(); save(lines.filter((l) => l.sku !== sku)); },
  clear() { save([]); },
};

export function useCart() {
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
}

export const cartCount = (l: CartLine[]) => l.reduce((n, x) => n + x.qty, 0);
export const CART_MAX_QTY = MAX_QTY;
