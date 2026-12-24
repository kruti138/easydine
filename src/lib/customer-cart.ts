export interface MenuItem {
  id: string;
  category_id: string;
  category_name: string;
  station_name: string;
  name: string;
  description: string;
  price: number;
  discount_percent: number;
  image_url: string;
  svg_icon: string;
  is_veg: number;
  dietary_type?: string;
  dietaryTags?: string[];
  prep_time_mins: number;
  spice_level: string;
  allergens: string;
  is_bestseller: number;
  is_todays_special: number;
  is_available: number;
  variants: Array<{ name: string; priceDelta: number }>;
  addons: Array<{ name: string; price: number }>;
  customizations: string[];
}

export interface CartItem {
  uid: string;
  menuItem: MenuItem;
  quantity: number;
  variantName: string;
  addonNames: string[];
  spiceLevel: string;
  specialInstructions: string;
  unitPrice: number;
}

export function computeCustomPrice(item: MenuItem, variantName: string, addonNames: string[]) {
  const base = item.price * (1 - (item.discount_percent || 0) / 100);
  const variant = item.variants.find(v => v.name === variantName)?.priceDelta || 0;
  const extras = addonNames.reduce((sum, name) => sum + (item.addons.find(a => a.name === name)?.price || 0), 0);
  return Math.round((base + variant + extras) * 100) / 100;
}

type Selection = Pick<CartItem, 'variantName' | 'addonNames' | 'spiceLevel' | 'specialInstructions' | 'quantity'>;

export function addDish(cart: CartItem[], menuItem: MenuItem, selection?: Selection): CartItem[] {
  const { variantName, addonNames, spiceLevel, specialInstructions, quantity } = selection ?? {
    variantName: menuItem.variants[0]?.name || '', addonNames: [],
    spiceLevel: menuItem.spice_level || 'MEDIUM', specialInstructions: '', quantity: 1,
  };
  const uid = JSON.stringify([menuItem.id, variantName, [...addonNames].sort(), spiceLevel, specialInstructions]);
  if (cart.some(line => line.uid === uid)) return changeQuantity(cart, uid, quantity);
  return [...cart, {
    uid, menuItem, quantity, variantName, addonNames: [...addonNames], spiceLevel, specialInstructions,
    unitPrice: computeCustomPrice(menuItem, variantName, addonNames),
  }];
}

export function changeQuantity(cart: CartItem[], uid: string, delta: number): CartItem[] {
  return cart.map(line => line.uid === uid ? { ...line, quantity: line.quantity + delta } : line)
    .filter(line => line.quantity > 0);
}

export function removeLastServing(cart: CartItem[], itemId: string): CartItem[] {
  for (let i = cart.length - 1; i >= 0; i--) {
    if (cart[i].menuItem.id === itemId) return changeQuantity(cart, cart[i].uid, -1);
  }
  return cart;
}
