/**
 * Text of a caught failure. The native database layer rejects with plain strings
 * rather than Error objects, so `(error as Error).message` would show "undefined".
 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return String(error);
}
