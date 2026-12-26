-- Add isDemo flags so demo datasets are strictly isolated and cleanly deletable
ALTER TABLE "states" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "destinations" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "zones" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "places" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "travel_spots" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "activities" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ExclusiveListing" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "trips" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "states_isDemo_idx" ON "states"("isDemo");
CREATE INDEX IF NOT EXISTS "destinations_isDemo_idx" ON "destinations"("isDemo");
CREATE INDEX IF NOT EXISTS "zones_isDemo_idx" ON "zones"("isDemo");
CREATE INDEX IF NOT EXISTS "places_isDemo_idx" ON "places"("isDemo");
CREATE INDEX IF NOT EXISTS "travel_spots_isDemo_idx" ON "travel_spots"("isDemo");
CREATE INDEX IF NOT EXISTS "activities_isDemo_idx" ON "activities"("isDemo");
CREATE INDEX IF NOT EXISTS "ExclusiveListing_isDemo_idx" ON "ExclusiveListing"("isDemo");
CREATE INDEX IF NOT EXISTS "users_isDemo_idx" ON "users"("isDemo");
CREATE INDEX IF NOT EXISTS "trips_isDemo_idx" ON "trips"("isDemo");
