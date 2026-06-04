/*
  Warnings:

  - You are about to drop the column `travelSpotId` on the `activities` table. All the data in the column will be lost.
  - You are about to drop the `_TripDestinations` table. If the table is not empty, all the data it contains will be lost.
  - A unique constraint covering the columns `[slug]` on the table `destinations` will be added. If there are existing duplicate values, this will fail.
  - Added the required column `spot_id` to the `activities` table without a default value. This is not possible if the table is not empty.
  - Added the required column `slug` to the `destinations` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "DestinationType" AS ENUM ('city', 'region', 'island', 'district');

-- CreateEnum
CREATE TYPE "SlotType" AS ENUM ('MORNING', 'AFTERNOON', 'EVENING');

-- DropForeignKey
ALTER TABLE "_TripDestinations" DROP CONSTRAINT "_TripDestinations_A_fkey";

-- DropForeignKey
ALTER TABLE "_TripDestinations" DROP CONSTRAINT "_TripDestinations_B_fkey";

-- DropForeignKey
ALTER TABLE "activities" DROP CONSTRAINT "activities_travelSpotId_fkey";

-- AlterTable
ALTER TABLE "activities" DROP COLUMN "travelSpotId",
ADD COLUMN     "spot_id" TEXT NOT NULL,
ADD COLUMN     "vendorRequired" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "destinations" ADD COLUMN     "avgDays" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "priorityScore" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "slug" TEXT NOT NULL,
ADD COLUMN     "type" "DestinationType" NOT NULL DEFAULT 'city';

-- AlterTable
ALTER TABLE "states" ADD COLUMN     "country" TEXT NOT NULL DEFAULT 'India';

-- AlterTable
ALTER TABLE "trips" ADD COLUMN     "stateId" TEXT,
ADD COLUMN     "travelStyle" TEXT DEFAULT 'Balanced',
ADD COLUMN     "travelType" TEXT DEFAULT 'Adventure';

-- DropTable
DROP TABLE "_TripDestinations";

-- CreateTable
CREATE TABLE "trip_destinations" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "orderIndex" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "trip_destinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "itinerary_days" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "dayNumber" INTEGER NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "destinationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "itinerary_days_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "itinerary_slots" (
    "id" TEXT NOT NULL,
    "dayId" TEXT NOT NULL,
    "slotType" "SlotType" NOT NULL,
    "startTime" VARCHAR(5),
    "endTime" VARCHAR(5),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "itinerary_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "itinerary_spots" (
    "id" TEXT NOT NULL,
    "slotId" TEXT NOT NULL,
    "spotId" TEXT NOT NULL,
    "visitOrder" INTEGER NOT NULL,
    "travelMinutesFromPrevious" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "itinerary_spots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "itinerary_days_tripId_idx" ON "itinerary_days"("tripId");

-- CreateIndex
CREATE UNIQUE INDEX "itinerary_days_tripId_dayNumber_key" ON "itinerary_days"("tripId", "dayNumber");

-- CreateIndex
CREATE INDEX "itinerary_slots_dayId_idx" ON "itinerary_slots"("dayId");

-- CreateIndex
CREATE INDEX "itinerary_spots_slotId_idx" ON "itinerary_spots"("slotId");

-- CreateIndex
CREATE INDEX "itinerary_spots_spotId_idx" ON "itinerary_spots"("spotId");

-- CreateIndex
CREATE UNIQUE INDEX "destinations_slug_key" ON "destinations"("slug");

-- AddForeignKey
ALTER TABLE "activities" ADD CONSTRAINT "activities_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "travel_spots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_destinations" ADD CONSTRAINT "trip_destinations_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_destinations" ADD CONSTRAINT "trip_destinations_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "destinations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "itinerary_days" ADD CONSTRAINT "itinerary_days_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "itinerary_days" ADD CONSTRAINT "itinerary_days_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "destinations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "itinerary_slots" ADD CONSTRAINT "itinerary_slots_dayId_fkey" FOREIGN KEY ("dayId") REFERENCES "itinerary_days"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "itinerary_spots" ADD CONSTRAINT "itinerary_spots_slotId_fkey" FOREIGN KEY ("slotId") REFERENCES "itinerary_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "itinerary_spots" ADD CONSTRAINT "itinerary_spots_spotId_fkey" FOREIGN KEY ("spotId") REFERENCES "travel_spots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
