CREATE TABLE IF NOT EXISTS image_assets (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_type TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  public_id TEXT NOT NULL,
  secure_url TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  format TEXT,
  bytes INTEGER,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
  UNIQUE(restaurant_id, owner_type, owner_id)
);

ALTER TABLE categories ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_image_assets_public_id ON image_assets(public_id);
CREATE INDEX IF NOT EXISTS idx_image_assets_restaurant ON image_assets(restaurant_id);

ALTER TABLE image_assets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS easydine_image_asset_scope ON image_assets;
CREATE POLICY easydine_image_asset_scope ON image_assets
  FOR ALL
  USING (
    restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
    OR current_setting('app.system_access', true) = 'true'
  )
  WITH CHECK (
    restaurant_id::text = NULLIF(current_setting('app.tenant_id', true), '')
    OR current_setting('app.system_access', true) = 'true'
  );
