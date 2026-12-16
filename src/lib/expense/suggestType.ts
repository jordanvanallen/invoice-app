import type { ExpenseType } from './types';

/**
 * A type for an expense, guessed from its description: "Fuel, Highway 401" is
 * Fuel, "4 winter tires" is Tires. Used to offer types for expenses entered
 * before types existed. A person agrees to the guesses before any is saved,
 * all of them at once, so a guess has to be a safe one:
 *
 * - For a type the app started with, only the words listed below, which say
 *   that kind of expense and little else.
 * - For a type the person added, only its whole name.
 * - Whole words only ("Gasket" is not gas), singular or plural.
 * - Nothing when two types fit, or none does.
 */

/** Words that say one of the starter types, keyed by that type's name in lower case. */
const WORDS_FOR = new Map<string, readonly string[]>([
  ['fuel', ['fuel', 'gas', 'gasoline', 'petrol', 'diesel', 'fill up', 'fillup']],
  ['tires', ['tire', 'tyre']],
  ['repairs & maintenance', ['repair', 'maintenance', 'oil change', 'brake', 'mechanic', 'tune up', 'wiper', 'alignment']],
  ['insurance', ['insurance']],
  ['parking & tolls', ['parking', 'toll', '407 etr', '407etr']],
  ['licence & registration', [
    'licence plate', 'license plate', 'plate sticker', 'plate renewal', 'vehicle registration', 'car registration',
    'licence renewal', 'license renewal', 'drivers licence', 'drivers license', 'driver s licence', 'driver s license',
  ]],
  ['computer & equipment', ['computer', 'laptop', 'monitor', 'tablet', 'keyboard']],
  ['software & subscriptions', ['software']],
  ['phone & internet', ['phone', 'internet', 'wifi', 'wi fi']],
  ['office supplies', ['office supplies', 'printer paper', 'copy paper', 'printer ink', 'ink', 'toner', 'pen', 'envelope', 'stapler']],
  ['professional fees', ['accountant', 'bookkeeping', 'bookkeeper', 'lawyer', 'legal fee', 'professional fee']],
]);

/** Names that hold one of the words above without meaning it. Taken out of a description before it is read. */
const NOT_WHAT_THEY_SAY = ['canadian tire'];

/** A name shorter than this, letters and digits counted, says too little to match on ("C++" is one letter). */
const SHORTEST_NAME = 3;

/** Lower case, accents off, everything but letters and digits turned into single spaces. */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Matches any of `phrases` (already plain: letters, digits and single spaces) as whole words, singular or plural. */
function wholeWords(phrases: readonly string[]): RegExp | null {
  const usable = phrases.filter((phrase) => phrase.length > 0);
  if (usable.length === 0) return null;
  return new RegExp(`(?:^| )(?:${usable.join('|')})(?:s|es)?(?: |$)`, 'u');
}

/** What in a description points at `type`. */
function cue(type: ExpenseType): RegExp | null {
  const starter = WORDS_FOR.get(type.name.trim().toLowerCase());
  if (starter) return wholeWords(starter);
  const name = plain(type.name);
  return name.replaceAll(' ', '').length >= SHORTEST_NAME ? wholeWords([name]) : null;
}

/**
 * A function that finds, for a description, the one type among `types` it
 * names, or null. `mayTake` narrows the types to those this expense may be
 * given. Built once for a list of types, then used for every expense.
 */
export function expenseTypeSuggester(
  types: readonly ExpenseType[],
): (description: string, mayTake?: (type: ExpenseType) => boolean) => ExpenseType | null {
  const cues = types.flatMap((type) => {
    const pattern = cue(type);
    return pattern ? [{ type, pattern }] : [];
  });
  return (description, mayTake = () => true) => {
    let text = plain(description);
    for (const phrase of NOT_WHAT_THEY_SAY) text = ` ${text} `.replaceAll(` ${phrase} `, ' ').trim();
    if (!text) return null;
    let found: ExpenseType | null = null;
    for (const { type, pattern } of cues) {
      if (!mayTake(type) || !pattern.test(text)) continue;
      if (found) return null; // it could mean either
      found = type;
    }
    return found;
  };
}

/** The one type among `types` that `description` names, or null. */
export function suggestExpenseType(description: string, types: readonly ExpenseType[]): ExpenseType | null {
  return expenseTypeSuggester(types)(description);
}
