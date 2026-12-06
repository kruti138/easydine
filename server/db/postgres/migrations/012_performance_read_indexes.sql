-- Match case-insensitive QR and table PIN lookups within a restaurant.
CREATE INDEX IF NOT EXISTS idx_tables_restaurant_upper_table_number
  ON tables (restaurant_id, upper(table_number));

-- Support the customer-scoped order history filter and newest-first ordering.
CREATE INDEX IF NOT EXISTS idx_orders_customer_history
  ON orders (restaurant_id, table_session_id, customer_session_id, created_at DESC);

-- Support the public menu's latest ten reviews without sorting a restaurant's full history.
CREATE INDEX IF NOT EXISTS idx_reviews_restaurant_created_at
  ON reviews (restaurant_id, created_at DESC);
