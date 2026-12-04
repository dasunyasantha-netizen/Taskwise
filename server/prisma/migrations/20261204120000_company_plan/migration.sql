-- Self-serve companies: a 30-day free trial, then the Free plan (3 team members) until subscribed.
ALTER TABLE "Company" ADD COLUMN "subscribed" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Company" ADD COLUMN "trialEndsAt" TIMESTAMP(3);
ALTER TABLE "Company" ADD COLUMN "createdByPhone" TEXT;
CREATE INDEX "Company_createdByPhone_idx" ON "Company"("createdByPhone");
