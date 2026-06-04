/*
  Warnings:

  - The values [CONFIRMED,REFUNDED] on the enum `BookingStatus` will be removed. If these variants are still used in the database, this will fail.
  - You are about to alter the column `unitPrice` on the `bill_items` table. The data in that column could be lost. The data in that column will be cast from `DoublePrecision` to `Integer`.
  - You are about to alter the column `totalPrice` on the `bill_items` table. The data in that column could be lost. The data in that column will be cast from `DoublePrecision` to `Integer`.
  - You are about to drop the column `discount` on the `bills` table. All the data in the column will be lost.
  - You are about to alter the column `subtotal` on the `bills` table. The data in that column could be lost. The data in that column will be cast from `DoublePrecision` to `Integer`.
  - You are about to alter the column `taxAmount` on the `bills` table. The data in that column could be lost. The data in that column will be cast from `DoublePrecision` to `Integer`.
  - You are about to alter the column `grandTotal` on the `bills` table. The data in that column could be lost. The data in that column will be cast from `DoublePrecision` to `Integer`.
  - You are about to drop the column `bestTimeToVisit` on the `travel_spots` table. All the data in the column will be lost.
  - You are about to drop the column `durationMinutes` on the `travel_spots` table. All the data in the column will be lost.
  - You are about to drop the column `imageUrl` on the `travel_spots` table. All the data in the column will be lost.
  - A unique constraint covering the columns `[slug]` on the table `travel_spots` will be added. If there are existing duplicate values, this will fail.
  - Added the required column `platformFee` to the `bills` table without a default value. This is not possible if the table is not empty.
  - Added the required column `slug` to the `travel_spots` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "SpotType" AS ENUM ('waterfall', 'viewpoint', 'cave', 'market', 'lake', 'village', 'museum', 'trek', 'temple', 'park');

-- CreateEnum
CREATE TYPE "VisitSlot" AS ENUM ('morning', 'afternoon', 'evening', 'anytime');

-- CreateEnum
CREATE TYPE "DifficultyLevel" AS ENUM ('easy', 'moderate', 'hard');

-- CreateEnum
CREATE TYPE "UserPlan" AS ENUM ('FREE', 'PRO');

-- AlterEnum
BEGIN;
CREATE TYPE "BookingStatus_new" AS ENUM ('PENDING', 'ACCEPTED', 'PAID', 'REJECTED', 'CANCELLED');
ALTER TABLE "bookings" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "bookings" ALTER COLUMN "status" TYPE "BookingStatus_new" USING ("status"::text::"BookingStatus_new");
ALTER TABLE "booking_status_log" ALTER COLUMN "fromStatus" TYPE "BookingStatus_new" USING ("fromStatus"::text::"BookingStatus_new");
ALTER TABLE "booking_status_log" ALTER COLUMN "toStatus" TYPE "BookingStatus_new" USING ("toStatus"::text::"BookingStatus_new");
ALTER TYPE "BookingStatus" RENAME TO "BookingStatus_old";
ALTER TYPE "BookingStatus_new" RENAME TO "BookingStatus";
DROP TYPE "BookingStatus_old";
ALTER TABLE "bookings" ALTER COLUMN "status" SET DEFAULT 'PENDING';
COMMIT;

-- AlterEnum
ALTER TYPE "TripStatus" ADD VALUE 'CONFIRMED';

-- AlterTable
ALTER TABLE "activities" ADD COLUMN     "difficulty" VARCHAR(20) NOT NULL DEFAULT 'Moderate',
ADD COLUMN     "durationMinutes" INTEGER NOT NULL DEFAULT 60;

-- AlterTable
ALTER TABLE "bill_items" ALTER COLUMN "unitPrice" SET DATA TYPE INTEGER,
ALTER COLUMN "totalPrice" SET DATA TYPE INTEGER;

-- AlterTable
ALTER TABLE "bills" DROP COLUMN "discount",
ADD COLUMN     "isPaid" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "platformFee" INTEGER NOT NULL,
ALTER COLUMN "subtotal" SET DATA TYPE INTEGER,
ALTER COLUMN "taxAmount" SET DEFAULT 0,
ALTER COLUMN "taxAmount" SET DATA TYPE INTEGER,
ALTER COLUMN "grandTotal" SET DATA TYPE INTEGER;

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "activityId" TEXT,
ALTER COLUMN "tripId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "travel_spots" DROP COLUMN "bestTimeToVisit",
DROP COLUMN "durationMinutes",
DROP COLUMN "imageUrl",
ADD COLUMN     "aiSummary" TEXT,
ADD COLUMN     "bestMonths" TEXT,
ADD COLUMN     "closedDays" JSONB DEFAULT '[]',
ADD COLUMN     "closingTime" VARCHAR(5),
ADD COLUMN     "difficultyLevel" "DifficultyLevel" NOT NULL DEFAULT 'easy',
ADD COLUMN     "entryFee" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "galleryUrls" JSONB DEFAULT '[]',
ADD COLUMN     "localTransportInfo" TEXT,
ADD COLUMN     "moneySavingTip" TEXT,
ADD COLUMN     "openingTime" VARCHAR(5),
ADD COLUMN     "priorityScore" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "recommendedVisitSlot" "VisitSlot" NOT NULL DEFAULT 'anytime',
ADD COLUMN     "scamWarning" TEXT,
ADD COLUMN     "slug" TEXT NOT NULL,
ADD COLUMN     "suitableFor" JSONB DEFAULT '[]',
ADD COLUMN     "tags" JSONB DEFAULT '[]',
ADD COLUMN     "thumbnailUrl" TEXT,
ADD COLUMN     "travelTip" TEXT,
ADD COLUMN     "type" "SpotType" NOT NULL DEFAULT 'park',
ADD COLUMN     "visitDurationMinutes" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "walkingRequiredMinutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "zoneId" TEXT;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "aiGenerationsCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "plan" "UserPlan" NOT NULL DEFAULT 'FREE';

-- CreateTable
CREATE TABLE "zones" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "zones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_TripDestinations" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "zones_name_destinationId_key" ON "zones"("name", "destinationId");

-- CreateIndex
CREATE UNIQUE INDEX "_TripDestinations_AB_unique" ON "_TripDestinations"("A", "B");

-- CreateIndex
CREATE INDEX "_TripDestinations_B_index" ON "_TripDestinations"("B");

-- CreateIndex
CREATE UNIQUE INDEX "travel_spots_slug_key" ON "travel_spots"("slug");

-- AddForeignKey
ALTER TABLE "zones" ADD CONSTRAINT "zones_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "destinations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "travel_spots" ADD CONSTRAINT "travel_spots_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "activities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_TripDestinations" ADD CONSTRAINT "_TripDestinations_A_fkey" FOREIGN KEY ("A") REFERENCES "destinations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_TripDestinations" ADD CONSTRAINT "_TripDestinations_B_fkey" FOREIGN KEY ("B") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;
