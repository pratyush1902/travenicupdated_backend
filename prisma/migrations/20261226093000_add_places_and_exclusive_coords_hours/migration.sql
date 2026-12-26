-- CreateEnum
CREATE TYPE "PlaceCategory" AS ENUM ('food', 'atm', 'fuel', 'toilet', 'pharmacy', 'hospital');

-- AlterTable
ALTER TABLE "ExclusiveListing" ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION,
ADD COLUMN     "open24Hours" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "weekly_opening_hours" JSONB;

-- CreateTable
CREATE TABLE "places" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "PlaceCategory" NOT NULL,
    "destinationId" TEXT NOT NULL,
    "zoneId" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "address" TEXT,
    "phone" VARCHAR(40),
    "weekly_opening_hours" JSONB,
    "open24Hours" BOOLEAN NOT NULL DEFAULT false,
    "priceForOne" INTEGER,
    "dietTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source" VARCHAR(60) NOT NULL DEFAULT 'manual',
    "verifiedAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "places_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "places_category_isActive_idx" ON "places"("category", "isActive");

-- CreateIndex
CREATE INDEX "places_destinationId_category_idx" ON "places"("destinationId", "category");

-- CreateIndex
CREATE INDEX "places_latitude_longitude_idx" ON "places"("latitude", "longitude");

-- CreateIndex
CREATE INDEX "places_verifiedAt_idx" ON "places"("verifiedAt");

-- CreateIndex
CREATE INDEX "ExclusiveListing_destinationId_isActive_idx" ON "ExclusiveListing"("destinationId", "isActive");

-- CreateIndex
CREATE INDEX "ExclusiveListing_latitude_longitude_idx" ON "ExclusiveListing"("latitude", "longitude");

-- AddForeignKey
ALTER TABLE "places" ADD CONSTRAINT "places_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "destinations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "places" ADD CONSTRAINT "places_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

