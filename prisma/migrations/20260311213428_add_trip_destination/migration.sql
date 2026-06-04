/*
  Warnings:

  - Added the required column `destinationId` to the `trips` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "trips" ADD COLUMN     "destinationId" TEXT NOT NULL,
ADD COLUMN     "travelerCount" INTEGER NOT NULL DEFAULT 1;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "destinations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
