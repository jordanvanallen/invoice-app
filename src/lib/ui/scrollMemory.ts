/**
 * Where each page was scrolled to when it was left, so that going back to a
 * list from one of its records lands where the list was, while a page opened
 * afresh starts at its top. The pages scroll inside the app's own `<main>`,
 * which the router knows nothing about.
 */
const leftAt = new Map<string, number>();
let returningTo: string | null = null;

/** Note where `path` is scrolled to as it is left. */
export function rememberScroll(path: string, top: number): void {
  leftAt.set(path, top);
}

/** Call just before navigating back to a list from one of its records ("← Back to history"). */
export function returnTo(path: string): void {
  returningTo = path;
}

/**
 * Where to scroll to on arriving at `path`: where it was left, when this is a
 * way back to it (the Back gesture, or a Back button that called `returnTo`),
 * and otherwise the top.
 */
export function scrollOnArrival(path: string, wentBack: boolean): number {
  const back = wentBack || returningTo === path;
  returningTo = null;
  return back ? leftAt.get(path) ?? 0 : 0;
}
