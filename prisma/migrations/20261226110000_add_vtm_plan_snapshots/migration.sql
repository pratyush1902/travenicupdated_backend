-- Create VtmPlanSnapshot table for live itinerary change Undo & before/after auditing
CREATE TABLE IF NOT EXISTS "vtm_plan_snapshots" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "dayId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "state" VARCHAR(40) NOT NULL,
    "actionType" VARCHAR(40) NOT NULL,
    "summary" TEXT,
    "beforeSlotsJson" JSONB NOT NULL,
    "afterSlotsJson" JSONB NOT NULL,
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vtm_plan_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "vtm_plan_snapshots_tripId_createdAt_idx" ON "vtm_plan_snapshots"("tripId", "createdAt");
CREATE INDEX IF NOT EXISTS "vtm_plan_snapshots_userId_idx" ON "vtm_plan_snapshots"("userId");

ALTER TABLE "vtm_plan_snapshots" ADD CONSTRAINT "vtm_plan_snapshots_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vtm_plan_snapshots" ADD CONSTRAINT "vtm_plan_snapshots_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
