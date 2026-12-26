-- AlterTable
ALTER TABLE "ExclusiveListing" ADD COLUMN     "verifiedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "travel_spots" ADD COLUMN     "open24Hours" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "weekly_opening_hours" JSONB;

-- CreateIndex
CREATE INDEX "ExclusiveListing_verifiedAt_idx" ON "ExclusiveListing"("verifiedAt");

