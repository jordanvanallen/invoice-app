import { writable } from 'svelte/store';
import type { SaveResult } from '$lib/pdf/generate';

/** The currently-visible save toast (null = hidden). App-wide. */
export const toast = writable<SaveResult | null>(null);

let timer: ReturnType<typeof setTimeout> | null = null;

export function showSaveToast(r: SaveResult): void {
  toast.set(r);
  if (timer) clearTimeout(timer);
  // A save that went somewhere unexpected, or nowhere, stays up long enough to read.
  timer = setTimeout(() => toast.set(null), r.fellBack && r.problem ? 20000 : 6000);
}

export function dismissToast(): void {
  if (timer) clearTimeout(timer);
  toast.set(null);
}

/**
 * Clear a plain "Saved …" toast out of the way of something about to be shown where it sits
 * (in a small window it covers the note about printing). One that reports a problem stays:
 * it has not been read yet.
 */
export function dismissRoutineToast(): void {
  let routine = false;
  toast.subscribe((current) => { routine = current !== null && !current.failed && !current.problem; })();
  if (routine) dismissToast();
}
