ALTER TABLE restaurants
  ADD COLUMN operational_status text NOT NULL DEFAULT 'OPEN'
    CHECK (operational_status IN ('OPEN', 'CLOSED', 'UNAVAILABLE', 'CLOSING', 'SCHEDULE')),
  ADD COLUMN operational_timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN operational_hours jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(operational_hours) = 'array');

ALTER TABLE orders ADD COLUMN inventory_reservation_recorded boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX idx_ingredients_restaurant_id_pair ON ingredients(restaurant_id, id);

CREATE TABLE order_inventory_reservations (
  restaurant_id text NOT NULL,
  order_id text NOT NULL,
  ingredient_id text NOT NULL,
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  status text NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED','CONSUMED','RELEASED')),
  PRIMARY KEY (order_id, ingredient_id),
  FOREIGN KEY (restaurant_id, order_id) REFERENCES orders(restaurant_id, id),
  FOREIGN KEY (restaurant_id, ingredient_id) REFERENCES ingredients(restaurant_id, id)
);
CREATE INDEX idx_active_inventory_reservations ON order_inventory_reservations(restaurant_id, ingredient_id)
  WHERE status = 'RESERVED';
ALTER TABLE order_inventory_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_inventory_reservations FORCE ROW LEVEL SECURITY;
CREATE POLICY easydine_inventory_reservation_scope ON order_inventory_reservations
  USING (easydine_private.context_valid() AND restaurant_id = current_setting('app.tenant_id', true))
  WITH CHECK (easydine_private.context_valid() AND restaurant_id = current_setting('app.tenant_id', true));

ALTER TABLE payments ADD COLUMN verified_at timestamptz;
