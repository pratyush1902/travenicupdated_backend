-- CreateEnum
CREATE TYPE "BlockType" AS ENUM ('TRAVEL', 'SPOT', 'ACTIVITY', 'FOOD', 'FREE_TIME');

-- CreateTable
CREATE TABLE "slots" (
    "id" TEXT NOT NULL,
    "day_id" TEXT NOT NULL,
    "slot_type" "SlotType" NOT NULL,
    "start_time" VARCHAR(5),
    "end_time" VARCHAR(5),
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blocks" (
    "id" TEXT NOT NULL,
    "slot_id" TEXT NOT NULL,
    "block_type" "BlockType" NOT NULL,
    "spot_id" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "start_time" VARCHAR(5),
    "end_time" VARCHAR(5),
    "duration" INTEGER NOT NULL DEFAULT 0,
    "order_index" INTEGER NOT NULL,
    "metadata" JSONB DEFAULT '{}',
    "from_spot_id" TEXT,
    "to_spot_id" TEXT,
    "distance_km" DOUBLE PRECISION,
    "travel_time_minutes" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "blocks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "slots_day_id_idx" ON "slots"("day_id");

-- CreateIndex
CREATE INDEX "blocks_slot_id_idx" ON "blocks"("slot_id");

-- CreateIndex
CREATE INDEX "blocks_spot_id_idx" ON "blocks"("spot_id");

-- AddForeignKey
ALTER TABLE "slots" ADD CONSTRAINT "slots_day_id_fkey" FOREIGN KEY ("day_id") REFERENCES "itinerary_days"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_slot_id_fkey" FOREIGN KEY ("slot_id") REFERENCES "slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "travel_spots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_from_spot_id_fkey" FOREIGN KEY ("from_spot_id") REFERENCES "travel_spots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_to_spot_id_fkey" FOREIGN KEY ("to_spot_id") REFERENCES "travel_spots"("id") ON DELETE SET NULL ON UPDATE CASCADE;
