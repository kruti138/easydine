import { expect, it } from 'vitest';
import { addDish, changeQuantity, removeLastServing, type MenuItem } from '../src/lib/customer-cart';

const dish: MenuItem = {
  id: '1', name: 'Paneer', category_id: 'c', category_name: 'Main', station_name: 'Kitchen',
  description: '', price: 150, discount_percent: 10, image_url: '', svg_icon: '', is_veg: 1,
  prep_time_mins: 15, spice_level: 'MEDIUM', allergens: '', is_bestseller: 0, is_todays_special: 0,
  is_available: 1, customizations: [], variants: [], addons: [],
};
const selection = {
  variantName: '', addonNames: [], spiceLevel: 'MEDIUM', specialInstructions: '', quantity: 2,
};

it('merges identical quick and customized selections without changing the previous cart', () => {
  const initial = addDish([], dish);
  const next = addDish(initial, dish, selection);
  expect(initial[0].quantity).toBe(1);
  expect(next).toHaveLength(1);
  expect(next[0]).toMatchObject({ quantity: 3, unitPrice: 135 });
  expect(changeQuantity(next, next[0].uid, -3)).toEqual([]);
});

it('charges variants and add-ons once per serving regardless of selection order', () => {
  const item = { ...dish, variants: [{ name: 'Large', priceDelta: 25 }],
    addons: [{ name: 'Chilli', price: 5 }, { name: 'Lime', price: 3 }] };
  const options = { ...selection, variantName: 'Large', addonNames: ['Lime', 'Chilli'] };
  const cart = addDish([], item, options);
  const next = addDish(cart, item, { ...options, addonNames: ['Chilli', 'Lime'] });
  expect(next).toHaveLength(1);
  expect(next[0]).toMatchObject({ quantity: 4, unitPrice: 168, addonNames: ['Lime', 'Chilli'] });
});

it('keeps special instructions separate and removes the last matching serving first', () => {
  const cart = addDish([], dish);
  const next = addDish(cart, dish, { ...selection, quantity: 1, specialInstructions: 'No salt' });
  expect(next).toHaveLength(2);
  expect(removeLastServing(next, dish.id)).toEqual(cart);
  expect(removeLastServing(next, 'unknown')).toBe(next);
});
