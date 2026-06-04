-- AlterTable
ALTER TABLE "itinerary_spots" ADD COLUMN     "routeId" TEXT;

-- AlterTable
ALTER TABLE "travel_routes" ADD COLUMN     "geometry" TEXT;

-- AddForeignKey
ALTER TABLE "itinerary_spots" ADD CONSTRAINT "itinerary_spots_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "travel_routes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
