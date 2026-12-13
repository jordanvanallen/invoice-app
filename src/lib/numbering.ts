export function formatInvoiceNumber(seq: number, year: number): string {
  return `${seq}-${year}`;
}

export interface OverrideResult {
  ok: boolean;
  message?: string;
}

/**
 * Validate a manually-entered sequence against the sequences already used this year.
 * `earlierThrough` is the highest number recorded as an earlier invoice (one that
 * predates the app) for the year; in-app invoices must be numbered above it.
 */
export function checkOverride(seq: number, takenSeqs: number[], earlierThrough = 0): OverrideResult {
  if (!Number.isInteger(seq) || seq <= 0) {
    return { ok: false, message: 'Invoice number must be a positive integer.' };
  }
  if (seq <= earlierThrough) {
    return {
      ok: false,
      message: earlierThrough === 1
        ? 'Invoice number 1 is kept for an earlier invoice this year.'
        : `Invoice numbers 1 to ${earlierThrough} are kept for earlier invoices this year.`,
    };
  }
  if (takenSeqs.includes(seq)) {
    return { ok: false, message: `Invoice number ${seq} is already used this year.` };
  }
  const max = takenSeqs.length ? Math.max(...takenSeqs) : 0;
  if (seq > max + 1) {
    return { ok: true, message: `This skips numbers ${max + 1}–${seq - 1}, leaving a gap.` };
  }
  return { ok: true };
}
