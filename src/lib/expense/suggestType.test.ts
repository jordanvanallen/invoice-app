import { describe, expect, test } from 'vitest';
import { expenseTypeSuggester, suggestExpenseType } from './suggestType';
import type { ExpenseType } from './types';

const names: Array<[ExpenseType['category'], string]> = [
  ['vehicle', 'Fuel'], ['vehicle', 'Tires'], ['vehicle', 'Repairs & maintenance'], ['vehicle', 'Insurance'],
  ['vehicle', 'Parking & tolls'], ['vehicle', 'Licence & registration'],
  ['general', 'Computer & equipment'], ['general', 'Software & subscriptions'], ['general', 'Phone & internet'],
  ['general', 'Office supplies'], ['general', 'Professional fees'],
];
const types: ExpenseType[] = names.map(([category, name], index) => ({ id: index + 1, category, name, active: true }));
const suggested = (description: string, among = types) => suggestExpenseType(description, among)?.name ?? null;

describe('a type guessed from an expense description', () => {
  test('the type named in the description, however it is written', () => {
    expect(suggested('Fuel')).toBe('Fuel');
    expect(suggested('fuel')).toBe('Fuel');
    expect(suggested('FUEL - Highway 401 eastbound')).toBe('Fuel');
    expect(suggested('tires')).toBe('Tires');
    expect(suggested('4 winter tires, fitted')).toBe('Tires');
    expect(suggested('One new tire')).toBe('Tires');
    expect(suggested('Insurance, December')).toBe('Insurance');
    expect(suggested('Parking')).toBe('Parking & tolls');
    expect(suggested('Highway tolls')).toBe('Parking & tolls');
    expect(suggested('Office supplies')).toBe('Office supplies');
  });

  test('everyday words for the starter types', () => {
    expect(suggested('Gas')).toBe('Fuel');
    expect(suggested('Diesel fill-up')).toBe('Fuel');
    expect(suggested('Oil change')).toBe('Repairs & maintenance');
    expect(suggested('Front brakes')).toBe('Repairs & maintenance');
    expect(suggested('Licence plate sticker')).toBe('Licence & registration');
    expect(suggested('Cell phone bill')).toBe('Phone & internet');
    expect(suggested('Printer paper')).toBe('Office supplies');
    expect(suggested('Pens and envelopes')).toBe('Office supplies');
    expect(suggested('Accountant, year end')).toBe('Professional fees');
    expect(suggested('Accounting software, annual subscription')).toBe('Software & subscriptions');
  });

  test('only whole words count', () => {
    expect(suggested('Gasket')).toBeNull();
    expect(suggested('Refuelling stop')).toBeNull();
    expect(suggested('Retirement gift')).toBeNull();
    expect(suggested('Pencil case')).toBeNull();
  });

  test('nothing when no type fits, or two fit equally well', () => {
    expect(suggested('')).toBeNull();
    expect(suggested('Lunch with a client')).toBeNull();
    expect(suggested('Fuel and tires')).toBeNull();
    expect(suggested('Parking, and insurance')).toBeNull();
  });

  test('words that could mean something else are left alone', () => {
    // A shop's name, a kind of subscription, a kind of licence: none says what the expense was.
    expect(suggested('Canadian Tire washer fluid')).toBeNull();
    expect(suggested('Canadian Tire')).toBeNull();
    expect(suggested('Canadian Tire Canadian Tire')).toBeNull();
    expect(suggested('Natural gas for home office')).toBeNull();
    expect(suggested('Gas, and natural gas')).toBe('Fuel');
    expect(suggested('Car wash subscription')).toBeNull();
    expect(suggested('Windows licence')).toBeNull();
    expect(suggested('Conference registration')).toBeNull();
    expect(suggested('Paper towels')).toBeNull();
    expect(suggested('Tire repair')).toBeNull();
    // Still read where the rest of the description is clear.
    expect(suggested('4 tires from Canadian Tire')).toBe('Tires');
    expect(suggested('Licence plate sticker renewal')).toBe('Licence & registration');
    expect(suggested("Driver's licence renewal")).toBe('Licence & registration');
    expect(suggested('407 ETR')).toBe('Parking & tolls');
    expect(suggested('407ETR October')).toBe('Parking & tolls');
  });

  test('a type the person added is matched by its whole name only', () => {
    const added = (name: string, id: number): ExpenseType => ({ id, category: 'vehicle', name, active: true });
    const own: ExpenseType[] = [...types, added('Car wash', 99), added('Côté & Fils', 100), added('Winter storage and detailing', 101)];
    expect(suggested('Car wash, monthly pass', own)).toBe('Car wash');
    expect(suggested('Car washes', own)).toBe('Car wash');
    expect(suggested('Cote fils invoice', own)).toBe('Côté & Fils');
    expect(suggested('Wash', own)).toBeNull();
    expect(suggested('Winter coat', own)).toBeNull();
    expect(suggested('Winter storage and detailing, November', own)).toBe('Winter storage and detailing');
  });

  test('a name too short to mean anything, or that is also a word of the language the app is written in, suggests nothing wrongly', () => {
    const added = (name: string, id: number): ExpenseType => ({ id, category: 'general', name, active: true });
    const odd: ExpenseType[] = [...types, added('C++', 200), added('constructor', 201), added('__proto__', 202), added('toString', 203), added('&', 204), added('a.b', 205)];
    expect(suggested('C grade inspection', odd)).toBeNull();
    expect(suggested('C Training', [...odd, added('C++ Training', 210)])).toBeNull();
    expect(suggested('Invoice #407', [...odd, added('407', 211)])).toBeNull();
    expect(suggested('R&D materials', [...odd, added('R&D', 212)])).toBeNull();
    expect(suggested('Meals & entertainment, client lunch', [...odd, added('Meals & entertainment', 213)])).toBe('Meals & entertainment');
    expect(suggested('Fuel', odd)).toBe('Fuel');
    expect(suggested('constructor fees', odd)).toBe('constructor');
    expect(suggested('proto', odd)).toBeNull();
    expect(suggested('Lunch', odd)).toBeNull();
    expect(suggested('a b', odd)).toBeNull();
  });

  test('the starter words belong to the starter type in its own section, not to a namesake', () => {
    const namesake: ExpenseType = { id: 300, category: 'general', name: 'Fuel', active: true };
    const general = [...types.filter((type) => type.category === 'general'), namesake];
    // By its own name, like any type the person added; not by "diesel" or "gas".
    expect(suggested('Fuel for the generator', general)).toBe('Fuel');
    expect(suggested('Diesel', general)).toBeNull();
    expect(suggested('Gas', general)).toBeNull();
  });

  test('only among the types the expense may take', () => {
    const general = types.filter((type) => type.category === 'general');
    expect(suggested('Fuel', general)).toBeNull();
    expect(suggested('Fuel', [])).toBeNull();

    const suggest = expenseTypeSuggester(types);
    const generalOnly = (type: ExpenseType) => type.category === 'general';
    expect(suggest('Fuel', generalOnly)).toBeNull();
    // Two types fit, but only one of them may be taken.
    expect(suggest('Tire repair, and printer ink')).toBeNull();
    expect(suggest('Tire, and printer ink', generalOnly)?.name).toBe('Office supplies');
  });

  test('thousands of expenses are read quickly', () => {
    const many = [...types, ...Array.from({ length: 30 }, (_, index): ExpenseType => ({ id: 500 + index, category: 'general', name: `Custom type ${index}`, active: true }))];
    const suggest = expenseTypeSuggester(many);
    const started = performance.now();
    let found = 0;
    for (let index = 0; index < 5000; index += 1) {
      if (suggest(index % 3 === 0 ? `Fuel stop ${index}` : `Something else entirely, number ${index}`)) found += 1;
    }
    expect(found).toBe(1667);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
