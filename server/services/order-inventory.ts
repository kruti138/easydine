import { OrderUnavailableError } from '../lib/operations.ts';
import type { Database } from '../db/database.ts';

export function hasEnoughStock(stock: number, reserved: number, requested: number): boolean {
  return Math.round(stock * 1000) >= Math.round(reserved * 1000) + Math.round(requested * 1000);
}

export async function reserveOrderStock(
  db: Database, restaurantId: string, orderId: string, items: { menuItemId: string; quantity: number }[],
) {
  const recipes = await db.prepare(`
    SELECT r.menu_item_id, r.ingredient_id, r.qty_required FROM recipes r
    WHERE r.restaurant_id = ? AND r.menu_item_id = ANY(?::text[])
  `).all(restaurantId, [...new Set(items.map((item) => item.menuItemId))]);
  if (!recipes.length) return;
  const quantities = new Map<string, number>();
  for (const item of items) {
    quantities.set(item.menuItemId, (quantities.get(item.menuItemId) ?? 0) + item.quantity);
  }
  const demand = new Map<string, number>();
  for (const recipe of recipes) {
    const quantity = Number(recipe.qty_required);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Invalid inventory recipe configuration');
    const usage = quantity * (quantities.get(recipe.menu_item_id) ?? 0);
    demand.set(recipe.ingredient_id, (demand.get(recipe.ingredient_id) ?? 0) + usage);
  }

  // Every stock mutation locks ingredient rows before inspecting active reservations.
  const ingredients = await db.prepare(`
    SELECT id, name, stock_qty FROM ingredients
    WHERE restaurant_id = ? AND id = ANY(?::text[]) ORDER BY id FOR UPDATE
  `).all(restaurantId, [...demand.keys()]);
  if (ingredients.length !== demand.size) throw new Error('Invalid inventory recipe configuration');
  const reservations = await db.prepare(`
    SELECT ingredient_id, SUM(quantity) AS quantity FROM order_inventory_reservations
    WHERE restaurant_id = ? AND ingredient_id = ANY(?::text[]) AND status = 'RESERVED'
    GROUP BY ingredient_id
  `).all(restaurantId, [...demand.keys()]);
  const reserved = new Map(reservations.map((row) => [row.ingredient_id, Number(row.quantity)]));
  for (const ingredient of ingredients) {
    const quantity = Math.round(demand.get(ingredient.id)! * 1000) / 1000;
    if (!hasEnoughStock(Number(ingredient.stock_qty), reserved.get(ingredient.id) ?? 0, quantity)) {
      throw new OrderUnavailableError('An item is currently out of stock');
    }
    if (quantity > 0) await db.prepare(`
      INSERT INTO order_inventory_reservations (restaurant_id, order_id, ingredient_id, quantity)
      VALUES (?, ?, ?, ?)
    `).run(restaurantId, orderId, ingredient.id, quantity);
  }
}
