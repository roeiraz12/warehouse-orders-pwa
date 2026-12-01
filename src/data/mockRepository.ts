import type { OrdersRepository } from './repository';
import { buildSeed } from './seed';
import { MemoryDb, type MemoryState } from '../../supabase/functions/_shared/memoryDb.ts';
import { createOrderService } from '../../supabase/functions/_shared/service.ts';

/**
 * Demo mode: the same business rules as the cloud API, running in the browser
 * on top of seed data saved in localStorage (this device only).
 */

const STORAGE_KEY = 'order-manager.db.v2';
const SAVED_AT_KEY = 'order-manager.db.savedAt';

// Small delay so loading states behave like the network.
const latency = () => new Promise((r) => setTimeout(r, 60));

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const HOUR = 3600_000;

/** Moves every ISO timestamp in the saved demo data forward by `deltaMs`. */
function shiftDates<T>(value: T, deltaMs: number): T {
  if (typeof value === 'string') {
    return (ISO_DATE.test(value) ? new Date(Date.parse(value) + deltaMs).toISOString() : value) as T;
  }
  if (Array.isArray(value)) return value.map((v) => shiftDates(v, deltaMs)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, shiftDates(v, deltaMs)]),
    ) as T;
  }
  return value;
}

/**
 * Demo data is saved on the visitor's device. Without this, someone coming back
 * days later would find every order long overdue. The saved state is rebased so
 * that "now" stays where it was when it was last saved: the same orders are new,
 * due soon or late, and any changes the visitor made are kept.
 */
function read(): Partial<MemoryState> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const state = JSON.parse(raw) as MemoryState;
      const savedAt = Number(localStorage.getItem(SAVED_AT_KEY));
      if (!savedAt) return buildSeed(); // saved before rebasing existed: start fresh
      const delta = Date.now() - savedAt;
      if (delta < HOUR) return state;
      const rebased = shiftDates(state, delta);
      write(rebased);
      return rebased;
    }
  } catch {
    // Storage blocked or corrupted — fall through to a fresh seed.
  }
  return buildSeed();
}

function write(state: MemoryState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    localStorage.setItem(SAVED_AT_KEY, String(Date.now()));
  } catch {
    // Private mode / quota — the in-memory copy still works for this session.
  }
}

let db = new MemoryDb(read(), write);
let service = createOrderService(db);

const delayed = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
  async (...a: A): Promise<R> => {
    await latency();
    return fn(...a);
  };

export const mockRepository: OrdersRepository = {
  loadAll: delayed(() => service.loadAll()),
  createOrder: delayed((input, by) => service.createOrder(input, by)),
  setItemState: delayed((itemId, state, by, qty) => service.setItemState(itemId, state, by, qty)),
  touchOrder: delayed((orderId, by) => service.touchOrder(orderId, by)),
  reportIssue: delayed((orderId, message, by) => service.reportIssue(orderId, message, by)),
  completeOrder: delayed((orderId, by) => service.completeOrder(orderId, by)),
  markShipped: delayed((orderId, by) => service.markShipped(orderId, by)),
  acknowledgeAlert: delayed((alertId) => service.acknowledgeAlert(alertId)),

  subscribe(onExternalChange) {
    // Another tab on this device changed the data (manager + employee side by side).
    const handler = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return;
      db = new MemoryDb(read(), write);
      service = createOrderService(db);
      onExternalChange();
    };
    window.addEventListener('storage', handler);
    return () => window.removeEventListener('storage', handler);
  },

  async reset() {
    db = new MemoryDb(buildSeed(), write);
    service = createOrderService(db);
    write(db.state);
  },
};
