// The toast store (StatesDesk "Kurze Meldungen"): one short sentence at a time, gone after four seconds; a new one
// replaces the old. The host (`Toasts` in src/ui.tsx) draws it; screens call `toast(...)` after an action worked.
export type Shown = { id: number; text: string; danger: boolean };
export const TOAST_MS = 4000;

type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void };

// Arrows, not the bare functions: a browser refuses `setTimeout` called with another `this` (Illegal invocation).
export function createToasts(
  timers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as number) },
) {
  let shown: Shown | null = null;
  let handle: unknown = null;
  let id = 0;
  const subs = new Set<() => void>();
  const emit = () => {
    for (const s of subs) s();
  };
  return {
    show(text: string, danger = false) {
      if (handle !== null) timers.clear(handle);
      shown = { id: ++id, text, danger };
      const mine = id;
      handle = timers.set(() => {
        if (shown?.id !== mine) return;
        shown = null;
        handle = null;
        emit();
      }, TOAST_MS);
      emit();
    },
    get: () => shown,
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
  };
}

export const toasts = createToasts();
/** Show a toast: a confirmation, or `danger` for an error that has no field to sit next to. */
export const toast = (text: string, danger = false) => toasts.show(text, danger);
