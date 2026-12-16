import type { ExpenseType } from './types';

/**
 * A type for an expense, guessed from its description: "Fuel, Highway 401" is
 * Fuel, "4 winter tires" is Tires. Used to offer types for expenses entered
 * before types existed; a person always confirms the guess.
 *
 * A type is offered when its own name is in the description, or one of the
 * everyday words below for the types the app starts with. Nothing is offered
 * when two types fit equally well, or none does.
 */

/** Words that point at one of the starter types, keyed by that type's name in lower case. */
const WORDS_FOR: Readonly<Record<string, readonly string[]>> = {
  'fuel': ['gas', 'gasoline', 'petrol', 'diesel', 'fill up', 'fillup'],
  'tires': ['tire', 'tyre'],
  'repairs & maintenance': ['repair', 'maintenance', 'oil change', 'brake', 'mechanic', 'tune up', 'wiper', 'car battery', 'alignment'],
  'insurance': ['insurance'],
  'parking & tolls': ['parking', 'toll', '407 etr'],
  'licence & registration': ['licence', 'license', 'registration', 'plate sticker', 'plate renewal'],
  'computer & equipment': ['computer', 'laptop', 'monitor', 'tablet', 'keyboard'],
  'software & subscriptions': ['software', 'subscription'],
  'phone & internet': ['phone', 'internet', 'cell', 'mobile', 'wifi', 'wi fi'],
  'office supplies': ['office supplies', 'paper', 'ink', 'toner', 'pen', 'envelope', 'stapler', 'stamp'],
  'professional fees': ['accountant', 'bookkeeping', 'bookkeeper', 'lawyer', 'legal'],
};

/** Words in a type's name that say nothing about it. */
const SMALL_WORDS = new Set(['and', 'the', 'of', 'for', 'other', 'misc', 'general', 'expense', 'expenses', 'fees', 'fee', 'supplies']);

/** Lower case, accents off, everything but letters and digits turned into single spaces. */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Whether `phrase` (already plain) is in `text` (already plain) as whole words, singular or plural. */
function holds(text: string, phrase: string): boolean {
  const pattern = phrase.split(' ').map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(' ');
  return new RegExp(`(?:^| )${pattern}(?:s|es)?(?: |$)`, 'u').test(text);
}

/** The words and phrases that point at `type`, each with how much it counts. */
function cues(type: ExpenseType): Array<{ phrase: string; weight: number }> {
  const name = plain(type.name);
  if (!name) return [];
  const found = new Map<string, number>();
  // A name of several words, found whole, is a surer sign than any single word.
  found.set(name, name.includes(' ') ? 3 : 2);
  const words = name.split(' ').filter((word) => word.length > 2 && !SMALL_WORDS.has(word));
  for (const word of words) {
    if (!found.has(word)) found.set(word, 2);
    // "Tires" also answers to "tire".
    const singular = word.replace(/(?:es|s)$/u, '');
    if (singular.length > 2 && !found.has(singular)) found.set(singular, 2);
  }
  for (const phrase of WORDS_FOR[type.name.trim().toLowerCase()] ?? []) {
    if (!found.has(phrase)) found.set(phrase, 2);
  }
  return Array.from(found, ([phrase, weight]) => ({ phrase, weight }));
}

/**
 * The one type among `types` that `description` most clearly names, or null.
 * `types` is the list this expense may take (see the page that assigns them).
 */
export function suggestExpenseType(description: string, types: readonly ExpenseType[]): ExpenseType | null {
  const text = plain(description);
  if (!text) return null;
  let best: ExpenseType | null = null;
  let bestScore = 0;
  let tied = false;
  for (const type of types) {
    let score = 0;
    for (const { phrase, weight } of cues(type)) {
      if (holds(text, phrase)) score = Math.max(score, weight);
    }
    if (score === 0) continue;
    if (score > bestScore) { best = type; bestScore = score; tied = false; }
    else if (score === bestScore) tied = true;
  }
  return tied ? null : best;
}
