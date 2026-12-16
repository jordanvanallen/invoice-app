import { describe, expect, test } from 'vitest';
import { suggestExpenseType } from './suggestType';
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

  test('a clearer match wins over a passing word', () => {
    // "Repairs & maintenance" by its own word, "Tires" by its own word: equal, so no guess...
    expect(suggested('Tire repair')).toBeNull();
    // ...but a whole type name beats a single word of another.
    expect(suggested('Office supplies and a pen for the car insurance form')).toBe('Office supplies');
  });

  test('a type the person added is matched by its own name', () => {
    const own: ExpenseType[] = [...types, { id: 99, category: 'vehicle', name: 'Car wash', active: true }, { id: 100, category: 'general', name: 'Côté & Fils', active: true }];
    expect(suggested('Car wash, monthly pass', own)).toBe('Car wash');
    expect(suggested('Car washes', own)).toBe('Car wash');
    expect(suggested('Cote fils invoice', own)).toBe('Côté & Fils');
  });

  test('only among the types the expense may take', () => {
    const general = types.filter((type) => type.category === 'general');
    expect(suggested('Fuel', general)).toBeNull();
    expect(suggested('Fuel', [])).toBeNull();
  });
});
