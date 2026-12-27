-- CreateEnum
CREATE TYPE "BookingType" AS ENUM ('ACTIVITY', 'TRANSPORT');

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "scheduledDate" TIMESTAMP(3),
ADD COLUMN     "transportDetails" TEXT,
ADD COLUMN     "transportListingId" TEXT,
ADD COLUMN     "type" "BookingType" NOT NULL DEFAULT 'ACTIVITY';

-- AlterTable
ALTER TABLE "trip_passes" ALTER COLUMN "amount" SET DEFAULT 499;

-- CreateTable
CREATE TABLE "cart_items" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tripId" TEXT,
    "type" "BookingType" NOT NULL DEFAULT 'ACTIVITY',
    "activityId" TEXT,
    "transportListingId" TEXT,
    "numberOfPersons" INTEGER NOT NULL DEFAULT 1,
    "scheduledDate" TIMESTAMP(3),
    "transportDetails" TEXT,
    "price" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cart_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cart_items_userId_idx" ON "cart_items"("userId");

-- CreateIndex
CREATE INDEX "cart_items_tripId_idx" ON "cart_items"("tripId");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_transportListingId_fkey" FOREIGN KEY ("transportListingId") REFERENCES "transport_listings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "activities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_transportListingId_fkey" FOREIGN KEY ("transportListingId") REFERENCES "transport_listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
