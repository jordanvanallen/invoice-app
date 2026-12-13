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
