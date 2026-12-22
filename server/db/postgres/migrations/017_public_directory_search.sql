-- Supports literal case-insensitive substring searches of published restaurants.
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE INDEX IF NOT EXISTS idx_restaurants_public_name_trgm
  ON restaurants USING gin (name public.gin_trgm_ops)
  WHERE is_active = 1 AND onboarding_completed = 1;
