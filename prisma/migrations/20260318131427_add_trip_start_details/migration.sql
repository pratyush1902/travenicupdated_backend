-- CreateEnum
CREATE TYPE "TravelMode" AS ENUM ('flight', 'train', 'bus', 'car');

-- CreateEnum
CREATE TYPE "TravelType" AS ENUM ('inter_destination', 'intra_destination');

-- AlterTable
ALTER TABLE "blocks" ADD COLUMN     "travel_type" "TravelType";

-- CreateTable
CREATE TABLE "trip_start_details" (
    "id" TEXT NOT NULL,
    "trip_id" TEXT NOT NULL,
    "mode" "TravelMode" NOT NULL DEFAULT 'car',
    "from_location" TEXT NOT NULL,
    "to_location" TEXT NOT NULL,
    "arrival_time" TIMESTAMP(3) NOT NULL,
    "departure_time" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trip_start_details_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "trip_start_details_trip_id_key" ON "trip_start_details"("trip_id");

-- CreateIndex
CREATE INDEX "trip_start_details_trip_id_idx" ON "trip_start_details"("trip_id");

-- AddForeignKey
ALTER TABLE "trip_start_details" ADD CONSTRAINT "trip_start_details_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;
