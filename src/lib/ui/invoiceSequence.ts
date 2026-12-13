import { checkOverride } from '../numbering';

export type InvoiceSequenceStatus = 'checking' | 'invalid' | 'ready';

export interface InvoiceSequenceState {
  parsedSeq: number | null;
  draftSeq: number | null;
  status: InvoiceSequenceStatus;
  message: string;
  helperMessage: string;
}

export function draftSeqForPersistence(state: InvoiceSequenceState): number | null {
  if (state.status === 'ready') return state.draftSeq;
  if (state.status === 'checking') return state.parsedSeq;
  return null;
}

export function canPersistInvoiceSequence(state: InvoiceSequenceState): boolean {
  return draftSeqForPersistence(state) !== null;
}

/**
 * Sequence update for an ordinary draft save. Invalid or empty text must not
 * erase the last valid sequence, but the rest of the draft can still persist.
 */
export function draftSeqUpdateForPersistence(
  state: InvoiceSequenceState,
): number | null | undefined {
  if (state.status === 'ready') return state.draftSeq;
  if (state.status === 'checking' && state.parsedSeq !== null) return state.parsedSeq;
  return undefined;
}

export function shouldFillDefaultInvoiceSequence(invoiceSeqText: string): boolean {
  return !invoiceSeqText.trim();
}

/** The number the app last put in the invoice number box by itself, and for which invoice and year. */
export interface AutoInvoiceSequence {
  invoiceId: number;
  year: number;
  text: string;
}

interface DefaultInvoiceSequenceArgs {
  invoiceSeqText: string;
  invoiceId: number;
  invoiceYear: number;
  /** The next free number for `invoiceYear`. */
  next: number;
  /** What the app filled in last time, if it did. */
  auto: AutoInvoiceSequence | null;
  /** Highest earlier-invoice number for `invoiceYear` (0 when none). */
  earlierThrough?: number;
}

/**
 * The text for the invoice number box once the next free number for the
 * invoice's year is known, and whether that text is the app's own suggestion.
 *
 * An empty box gets the next number. So does a box still holding the app's
 * suggestion for a DIFFERENT year: when the invoice date moves to another year
 * the old year's number means nothing there (it would skip numbers, or land on
 * numbers kept for earlier invoices). So does a number at or below the year's
 * earlier invoices, whoever chose it: it can never be used, and it is what a
 * blank draft is left holding once earlier invoices are entered after it was
 * created. Any other number the person typed is never replaced.
 */
export function defaultInvoiceSequence({
  invoiceSeqText,
  invoiceId,
  invoiceYear,
  next,
  auto,
  earlierThrough = 0,
}: DefaultInvoiceSequenceArgs): { text: string; auto: AutoInvoiceSequence | null } {
  const current = invoiceSeqText.trim();
  const suggestion = String(next);
  const keptForEarlier = /^\d+$/.test(current) && Number(current) >= 1 && Number(current) <= earlierThrough;
  const staleSuggestion = auto !== null
    && auto.invoiceId === invoiceId
    && auto.year !== invoiceYear
    && auto.text === current;
  const text = shouldFillDefaultInvoiceSequence(invoiceSeqText) || staleSuggestion || keptForEarlier
    ? suggestion
    : invoiceSeqText;
  return {
    text,
    // A reopened draft that still shows the next free number counts as a suggestion too.
    auto: text.trim() === suggestion ? { invoiceId, year: invoiceYear, text: suggestion } : null,
  };
}

interface ResolveInvoiceSequenceArgs {
  invoiceSeqText: string;
  invoiceYear: number;
  takenSequences: number[];
  takenSequencesYear: number | null;
  /** Highest earlier-invoice number for the year (0 when none); loaded with `takenSequences`. */
  earlierThrough?: number;
}

interface ParsedInvoiceSequenceText {
  seq: number | null;
  message: string;
}

function parseInvoiceSequenceText(invoiceSeqText: string, invoiceYear: number): ParsedInvoiceSequenceText {
  const trimmed = invoiceSeqText.trim();
  if (!trimmed) return { seq: null, message: '' };
  const fullInvoiceNumber = trimmed.match(/^(\d+)\s*-\s*(\d{4})$/);
  if (fullInvoiceNumber && Number(fullInvoiceNumber[2]) !== invoiceYear) {
    return { seq: null, message: 'Invoice number year must match the invoice date year.' };
  }
  const value = Number(fullInvoiceNumber?.[1] ?? trimmed);
  if (!Number.isInteger(value) || value <= 0) {
    return { seq: null, message: '' };
  }
  return { seq: value, message: '' };
}

export function resolveInvoiceSequenceState({
  invoiceSeqText,
  invoiceYear,
  takenSequences,
  takenSequencesYear,
  earlierThrough = 0,
}: ResolveInvoiceSequenceArgs): InvoiceSequenceState {
  const parsed = parseInvoiceSequenceText(invoiceSeqText, invoiceYear);
  const parsedSeq = parsed.seq;

  if (parsed.message) {
    return {
      parsedSeq: null,
      draftSeq: null,
      status: 'invalid',
      message: parsed.message,
      helperMessage: '',
    };
  }

  if (takenSequencesYear !== invoiceYear) {
    return {
      parsedSeq,
      draftSeq: null,
      status: 'checking',
      message: 'Checking invoice number...',
      helperMessage: '',
    };
  }

  if (parsedSeq === null) {
    return {
      parsedSeq: null,
      draftSeq: null,
      status: 'invalid',
      message: 'Invoice number must be a positive integer.',
      helperMessage: '',
    };
  }

  const result = checkOverride(parsedSeq, takenSequences, earlierThrough);
  if (!result.ok) {
    return {
      parsedSeq,
      draftSeq: null,
      status: 'invalid',
      message: result.message ?? 'Invoice number must be a positive integer.',
      helperMessage: '',
    };
  }

  return {
    parsedSeq,
    draftSeq: parsedSeq,
    status: 'ready',
    message: '',
    helperMessage: result.message ?? '',
  };
}
