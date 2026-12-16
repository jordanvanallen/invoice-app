import type { ExpenseType } from './types';

/**
 * A type for an expense, guessed from its description: "Fuel, Highway 401" is
 * Fuel, "4 winter tires" is Tires. Used to offer types for expenses entered
 * before types existed. A person agrees to the guesses before any is saved,
 * all of them at once, so a guess has to be a safe one:
 *
 * - For a type the app started with (by its name and its section), only the
 *   words listed below, which say that kind of expense and little else.
 * - For a type the person added, only its whole name, and only a name made
 *   of words: not a number ("407") nor one whose signs carry meaning ("C++").
 * - Whole words only ("Gasket" is not gas), singular or plural.
 * - Nothing when two types fit, or none does.
 */

/** Words that say one of the starter types, keyed by that type's section and its name in lower case. */
const WORDS_FOR = new Map<string, readonly string[]>([
  ['vehicle:fuel', ['fuel', 'gas', 'gasoline', 'petrol', 'diesel', 'fill up', 'fillup']],
  ['vehicle:tires', ['tire', 'tyre']],
  ['vehicle:repairs & maintenance', ['repair', 'maintenance', 'oil change', 'brake', 'mechanic', 'tune up', 'wiper', 'alignment']],
  ['vehicle:insurance', ['insurance']],
  ['vehicle:parking & tolls', ['parking', 'toll', '407 etr', '407etr']],
  ['vehicle:licence & registration', [
    'licence plate', 'license plate', 'plate sticker', 'plate renewal', 'vehicle registration', 'car registration',
    'licence renewal', 'license renewal', 'drivers licence', 'drivers license', 'driver s licence', 'driver s license',
  ]],
  ['general:computer & equipment', ['computer', 'laptop', 'monitor', 'tablet', 'keyboard']],
  ['general:software & subscriptions', ['software']],
  ['general:phone & internet', ['phone', 'internet', 'wifi', 'wi fi']],
  ['general:office supplies', ['office supplies', 'printer paper', 'copy paper', 'printer ink', 'ink', 'toner', 'pen', 'envelope', 'stapler']],
  ['general:professional fees', ['accountant', 'bookkeeping', 'bookkeeper', 'lawyer', 'legal fee', 'professional fee']],
]);

/** Phrases that hold one of the words above without meaning it. Taken out of a description before it is read. */
const NOT_WHAT_THEY_SAY = /(?:^| )(?:canadian tire|natural gas)(?= |$)/gu;

/** A name with fewer letters than this says too little to match on. */
const FEWEST_LETTERS = 3;
/** A name of words, with only the signs that join words: one that reads the same with them taken out. */
const WORDS_ONLY = /^[\p{L}\p{M}\p{N}\s&,.'’\-/]+$/u;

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
  const starter = WORDS_FOR.get(`${type.category}:${type.name.trim().toLowerCase()}`);
  if (starter) return wholeWords(starter);
  if (!WORDS_ONLY.test(type.name)) return null;
  const name = plain(type.name);
  const letters = name.match(/\p{L}/gu)?.length ?? 0;
  return letters >= FEWEST_LETTERS ? wholeWords([name]) : null;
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
    const text = plain(description).replace(NOT_WHAT_THEY_SAY, ' ').trim();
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
