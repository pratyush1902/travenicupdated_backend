-- Idempotent non-destructive backfill migration for schema columns/tables previously pushed without a migration
DO $$ BEGIN
    CREATE TYPE "NotificationType" AS ENUM ('MORNING_BRIEF', 'BLOCK_REMINDER', 'TRANSIT_ALERT', 'TRIP_START', 'TRIP_END', 'EVENING_WRAP', 'SYSTEM');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "destinations"
  ADD COLUMN IF NOT EXISTS "budgetInfo" TEXT,
  ADD COLUMN IF NOT EXISTS "checklistInfo" TEXT,
  ADD COLUMN IF NOT EXISTS "hubInfo" TEXT;

ALTER TABLE "expenses"
  ADD COLUMN IF NOT EXISTS "splitAmong" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "travel_spots"
  ADD COLUMN IF NOT EXISTS "mentalEffort" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS "physicalEffort" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS "popularity" DOUBLE PRECISION NOT NULL DEFAULT 5.0,
  ADD COLUMN IF NOT EXISTS "reviewCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "reviewScore" DOUBLE PRECISION NOT NULL DEFAULT 4.5,
  ADD COLUMN IF NOT EXISTS "uniqueness" DOUBLE PRECISION NOT NULL DEFAULT 5.0;

ALTER TABLE "trips"
  ADD COLUMN IF NOT EXISTS "aiBudgetEstimate" JSONB,
  ADD COLUMN IF NOT EXISTS "clonedFromId" TEXT,
  ADD COLUMN IF NOT EXISTS "isTemplate" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "recap" JSONB,
  ADD COLUMN IF NOT EXISTS "startingCity" TEXT;

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "age" INTEGER,
  ADD COLUMN IF NOT EXISTS "city" TEXT,
  ADD COLUMN IF NOT EXISTS "country" TEXT,
  ADD COLUMN IF NOT EXISTS "isProfileComplete" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "notifications" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tripId" TEXT,
    "type" "NotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "dedupeKey" TEXT,
    "emailSent" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "spot_reviews" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "spotId" TEXT NOT NULL,
    "tripId" TEXT,
    "rating" INTEGER NOT NULL,
    "text" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spot_reviews_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "notifications_userId_readAt_idx" ON "notifications"("userId", "readAt");
CREATE INDEX IF NOT EXISTS "notifications_userId_createdAt_idx" ON "notifications"("userId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_userId_dedupeKey_key" ON "notifications"("userId", "dedupeKey");
CREATE INDEX IF NOT EXISTS "spot_reviews_spotId_idx" ON "spot_reviews"("spotId");
CREATE UNIQUE INDEX IF NOT EXISTS "spot_reviews_userId_spotId_key" ON "spot_reviews"("userId", "spotId");

DO $$ BEGIN
    ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE "spot_reviews" ADD CONSTRAINT "spot_reviews_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE "spot_reviews" ADD CONSTRAINT "spot_reviews_spotId_fkey" FOREIGN KEY ("spotId") REFERENCES "travel_spots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;
