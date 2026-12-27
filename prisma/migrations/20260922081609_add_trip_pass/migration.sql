-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED');

-- CreateEnum
CREATE TYPE "PaymentType" AS ENUM ('PLAN_UPGRADE', 'EXTRA_SLOT', 'TRANSPORT_BOOKING', 'TRIP_PASS');

-- CreateEnum
CREATE TYPE "TripPassStatus" AS ENUM ('UNATTACHED', 'ATTACHED');

-- CreateEnum
CREATE TYPE "TripRole" AS ENUM ('OWNER', 'EDITOR', 'VIEWER');

-- CreateEnum
CREATE TYPE "ExternalBookingType" AS ENUM ('FLIGHT', 'HOTEL', 'HOSTEL', 'TRAIN', 'BUS', 'CAB', 'FERRY', 'EXPERIENCE', 'OTHER');

-- CreateEnum
CREATE TYPE "ExternalBookingStatus" AS ENUM ('CONFIRMED', 'CANCELLED', 'PENDING', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ExclusiveCategory" AS ENUM ('HOSTEL', 'HOTEL', 'STAY', 'FOOD', 'SHOPPING', 'EXPERIENCE');

-- AlterTable
ALTER TABLE "blocks" ADD COLUMN     "whatsappNotified" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "dna" JSONB DEFAULT '{}',
ADD COLUMN     "extraItinerarySlots" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "payments" (
    "id" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "razorpayOrderId" TEXT NOT NULL,
    "razorpayPaymentId" TEXT,
    "razorpaySignature" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "type" "PaymentType" NOT NULL,
    "userId" TEXT NOT NULL,
    "tripId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_passes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tripId" TEXT,
    "paymentId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL DEFAULT 399,
    "status" "TripPassStatus" NOT NULL DEFAULT 'UNATTACHED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attachedAt" TIMESTAMP(3),

    CONSTRAINT "trip_passes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_members" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "TripRole" NOT NULL DEFAULT 'EDITOR',
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trip_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_models" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "imageUrl" TEXT,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicle_models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_providers" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "rating" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "city" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_listings" (
    "id" TEXT NOT NULL,
    "vehicle_model_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "price_per_day" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_transports" (
    "id" TEXT NOT NULL,
    "trip_id" TEXT NOT NULL,
    "listing_id" TEXT,
    "rental_type" TEXT,
    "rental_provider" TEXT,
    "rental_details" TEXT,
    "cab_provider" TEXT,
    "cab_details" TEXT,
    "estimated_cost" DOUBLE PRECISION,
    "is_paid" BOOLEAN NOT NULL DEFAULT false,
    "payment_status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "razorpay_order_id" TEXT,
    "razorpay_payment_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trip_transports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "category" TEXT NOT NULL DEFAULT 'Other',
    "merchant" TEXT,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "receiptUrl" TEXT,
    "tripId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "circuits" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "circuits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "circuit_stops" (
    "id" TEXT NOT NULL,
    "circuitId" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "orderIndex" INTEGER NOT NULL,
    "stayDays" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "circuit_stops_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_bookings" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "tripId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "ExternalBookingType" NOT NULL DEFAULT 'OTHER',
    "platform" VARCHAR(100),
    "title" TEXT NOT NULL,
    "confirmationNo" VARCHAR(100),
    "check_in" TIMESTAMP(3),
    "check_out" TIMESTAMP(3),
    "departure_time" TIMESTAMP(3),
    "arrival_time" TIMESTAMP(3),
    "from_location" TEXT,
    "to_location" TEXT,
    "guest_name" TEXT,
    "number_of_guests" INTEGER,
    "total_amount" DOUBLE PRECISION,
    "currency" TEXT DEFAULT 'INR',
    "status" "ExternalBookingStatus" NOT NULL DEFAULT 'CONFIRMED',
    "day_number" INTEGER,
    "raw_text" TEXT,
    "screenshot_url" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExclusiveListing" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "ExclusiveCategory" NOT NULL,
    "destinationId" TEXT NOT NULL,
    "shortDescription" TEXT NOT NULL,
    "description" TEXT,
    "image" TEXT,
    "gallery" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "address" TEXT,
    "price" TEXT,
    "rating" DOUBLE PRECISION,
    "phone" TEXT,
    "whatsapp" TEXT,
    "website" TEXT,
    "bookingUrl" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExclusiveListing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelerDNAAnswer" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "answerOptionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelerDNAAnswer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelerDNAAnswerOption" (
    "id" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "emoji" TEXT,
    "order" INTEGER NOT NULL,
    "signalWeights" JSONB NOT NULL,

    CONSTRAINT "TravelerDNAAnswerOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelerDNAProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "primaryArchetype" TEXT NOT NULL,
    "secondaryArchetype" TEXT,
    "scores" JSONB NOT NULL,
    "report" JSONB,
    "quizVersionId" TEXT NOT NULL,
    "aiModel" TEXT,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelerDNAProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelerDNAQuestion" (
    "id" TEXT NOT NULL,
    "quizVersionId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'SCENARIO',
    "order" INTEGER NOT NULL,
    "emoji" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "TravelerDNAQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelerDNAQuizVersion" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelerDNAQuizVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketplace_exclusives" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "price" DOUBLE PRECISION NOT NULL,
    "discount" DOUBLE PRECISION,
    "validUntil" TIMESTAMP(3),
    "imageUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marketplace_exclusives_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payments_razorpayOrderId_key" ON "payments"("razorpayOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_razorpayPaymentId_key" ON "payments"("razorpayPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "trip_passes_tripId_key" ON "trip_passes"("tripId");

-- CreateIndex
CREATE UNIQUE INDEX "trip_passes_paymentId_key" ON "trip_passes"("paymentId");

-- CreateIndex
CREATE INDEX "trip_passes_userId_idx" ON "trip_passes"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "trip_members_tripId_userId_key" ON "trip_members"("tripId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "trip_transports_trip_id_key" ON "trip_transports"("trip_id");

-- CreateIndex
CREATE UNIQUE INDEX "trip_transports_razorpay_order_id_key" ON "trip_transports"("razorpay_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "trip_transports_razorpay_payment_id_key" ON "trip_transports"("razorpay_payment_id");

-- CreateIndex
CREATE INDEX "expenses_tripId_idx" ON "expenses"("tripId");

-- CreateIndex
CREATE INDEX "expenses_userId_idx" ON "expenses"("userId");

-- CreateIndex
CREATE INDEX "idx_ext_book_trip" ON "external_bookings"("tripId");

-- CreateIndex
CREATE INDEX "idx_ext_book_user" ON "external_bookings"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "TravelerDNAQuizVersion_version_key" ON "TravelerDNAQuizVersion"("version");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_passes" ADD CONSTRAINT "trip_passes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_passes" ADD CONSTRAINT "trip_passes_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_passes" ADD CONSTRAINT "trip_passes_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_members" ADD CONSTRAINT "trip_members_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_members" ADD CONSTRAINT "trip_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_listings" ADD CONSTRAINT "transport_listings_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "transport_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_listings" ADD CONSTRAINT "transport_listings_vehicle_model_id_fkey" FOREIGN KEY ("vehicle_model_id") REFERENCES "vehicle_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_transports" ADD CONSTRAINT "trip_transports_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "transport_listings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_transports" ADD CONSTRAINT "trip_transports_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "circuit_stops" ADD CONSTRAINT "circuit_stops_circuitId_fkey" FOREIGN KEY ("circuitId") REFERENCES "circuits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "circuit_stops" ADD CONSTRAINT "circuit_stops_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "destinations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_bookings" ADD CONSTRAINT "fk_ext_book_trip" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ExclusiveListing" ADD CONSTRAINT "ExclusiveListing_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "destinations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelerDNAAnswer" ADD CONSTRAINT "TravelerDNAAnswer_answerOptionId_fkey" FOREIGN KEY ("answerOptionId") REFERENCES "TravelerDNAAnswerOption"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelerDNAAnswer" ADD CONSTRAINT "TravelerDNAAnswer_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "TravelerDNAProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelerDNAAnswerOption" ADD CONSTRAINT "TravelerDNAAnswerOption_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "TravelerDNAQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelerDNAProfile" ADD CONSTRAINT "TravelerDNAProfile_quizVersionId_fkey" FOREIGN KEY ("quizVersionId") REFERENCES "TravelerDNAQuizVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelerDNAProfile" ADD CONSTRAINT "TravelerDNAProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelerDNAQuestion" ADD CONSTRAINT "TravelerDNAQuestion_quizVersionId_fkey" FOREIGN KEY ("quizVersionId") REFERENCES "TravelerDNAQuizVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
