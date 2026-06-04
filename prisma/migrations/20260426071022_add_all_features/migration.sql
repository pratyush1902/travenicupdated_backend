/*
  Warnings:

  - A unique constraint covering the columns `[referralCode]` on the table `users` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "users" ADD COLUMN     "referralCode" TEXT,
ADD COLUMN     "referredBy" TEXT;

-- CreateTable
CREATE TABLE "spot_visits" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "spotId" TEXT NOT NULL,
    "tripId" TEXT,
    "tripDayId" TEXT,
    "visitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rating" INTEGER,
    "notes" TEXT,

    CONSTRAINT "spot_visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_checklists" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "item" TEXT NOT NULL,
    "isChecked" BOOLEAN NOT NULL DEFAULT false,
    "category" VARCHAR(30) NOT NULL DEFAULT 'general',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trip_checklists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_notes" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "dayNumber" INTEGER,
    "content" TEXT NOT NULL,
    "mood" VARCHAR(10),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trip_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_share_tokens" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trip_share_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "used" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "spot_visits_userId_idx" ON "spot_visits"("userId");

-- CreateIndex
CREATE INDEX "spot_visits_tripId_idx" ON "spot_visits"("tripId");

-- CreateIndex
CREATE UNIQUE INDEX "spot_visits_userId_spotId_tripId_key" ON "spot_visits"("userId", "spotId", "tripId");

-- CreateIndex
CREATE INDEX "trip_checklists_tripId_idx" ON "trip_checklists"("tripId");

-- CreateIndex
CREATE INDEX "trip_notes_tripId_idx" ON "trip_notes"("tripId");

-- CreateIndex
CREATE INDEX "trip_notes_userId_idx" ON "trip_notes"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "trip_share_tokens_token_key" ON "trip_share_tokens"("token");

-- CreateIndex
CREATE INDEX "trip_share_tokens_token_idx" ON "trip_share_tokens"("token");

-- CreateIndex
CREATE INDEX "trip_share_tokens_tripId_idx" ON "trip_share_tokens"("tripId");

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_token_key" ON "password_reset_tokens"("token");

-- CreateIndex
CREATE INDEX "password_reset_tokens_token_idx" ON "password_reset_tokens"("token");

-- CreateIndex
CREATE INDEX "password_reset_tokens_email_idx" ON "password_reset_tokens"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_referralCode_key" ON "users"("referralCode");

-- AddForeignKey
ALTER TABLE "spot_visits" ADD CONSTRAINT "spot_visits_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_notes" ADD CONSTRAINT "trip_notes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
