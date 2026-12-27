-- DropForeignKey
ALTER TABLE "circuit_stops" DROP CONSTRAINT "circuit_stops_circuitId_fkey";

-- DropForeignKey
ALTER TABLE "circuit_stops" DROP CONSTRAINT "circuit_stops_destinationId_fkey";

-- AlterTable
ALTER TABLE "circuit_stops" DROP COLUMN "circuitId",
DROP COLUMN "createdAt",
DROP COLUMN "destinationId",
DROP COLUMN "orderIndex",
DROP COLUMN "stayDays",
DROP COLUMN "updatedAt",
ADD COLUMN     "average_stay_time" TEXT NOT NULL DEFAULT '1 day',
ADD COLUMN     "circuit_id" TEXT NOT NULL,
ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "destination_id" TEXT NOT NULL,
ADD COLUMN     "recommended_activities" JSONB DEFAULT '[]',
ADD COLUMN     "stop_order" INTEGER NOT NULL,
ADD COLUMN     "transport_options" JSONB DEFAULT '[]',
ADD COLUMN     "travel_time_to_next_stop" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL,
ADD COLUMN     "weather_sensitivity" TEXT;

-- AlterTable
ALTER TABLE "circuits" DROP COLUMN "createdAt",
DROP COLUMN "name",
DROP COLUMN "updatedAt",
ADD COLUMN     "backpacker_score" DOUBLE PRECISION NOT NULL DEFAULT 5.0,
ADD COLUMN     "best_season" TEXT,
ADD COLUMN     "circuit_name" TEXT NOT NULL,
ADD COLUMN     "cover_image" TEXT,
ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "destination_state" TEXT NOT NULL,
ADD COLUMN     "difficulty_level" TEXT NOT NULL DEFAULT 'moderate',
ADD COLUMN     "estimated_budget" DOUBLE PRECISION,
ADD COLUMN     "is_featured" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "is_trending" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "recommended_duration" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "region" TEXT,
ADD COLUMN     "slug" TEXT NOT NULL,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'active',
ADD COLUMN     "tags" JSONB DEFAULT '[]',
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL;

-- CreateTable
CREATE TABLE "seasonal_infos" (
    "id" TEXT NOT NULL,
    "circuit_id" TEXT NOT NULL,
    "season" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ideal',
    "warning_note" TEXT,
    "tips" JSONB DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "seasonal_infos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "circuit_stops_circuit_id_stop_order_key" ON "circuit_stops"("circuit_id", "stop_order");

-- CreateIndex
CREATE UNIQUE INDEX "circuits_slug_key" ON "circuits"("slug");

-- AddForeignKey
ALTER TABLE "circuit_stops" ADD CONSTRAINT "circuit_stops_circuit_id_fkey" FOREIGN KEY ("circuit_id") REFERENCES "circuits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "circuit_stops" ADD CONSTRAINT "circuit_stops_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "destinations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seasonal_infos" ADD CONSTRAINT "seasonal_infos_circuit_id_fkey" FOREIGN KEY ("circuit_id") REFERENCES "circuits"("id") ON DELETE CASCADE ON UPDATE CASCADE;
