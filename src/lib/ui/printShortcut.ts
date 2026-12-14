/**
 * Whether a key press is the platform's Print shortcut: Command-P on a Mac,
 * Control-P elsewhere (either is accepted, with no other modifier held).
 *
 * The webview has no Print of its own for it to reach: without a handler,
 * Command-P on a report page did nothing at all.
 */
/** (A key held down repeats: callers act on the first press only, see `event.repeat`.) */
export function isPrintShortcut(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'p';
}
