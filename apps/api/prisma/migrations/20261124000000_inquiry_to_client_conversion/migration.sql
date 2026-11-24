-- Links a won project inquiry to the client portal account it became, so the funnel
-- (enquiry -> build -> portal access) is traceable in one query instead of by hand.

ALTER TYPE "InquiryActivityType" ADD VALUE IF NOT EXISTS 'CONVERTED';

ALTER TABLE "client_accounts" ADD COLUMN "inquiryId" UUID;

-- One account per inquiry: a lead cannot be converted twice.
CREATE UNIQUE INDEX "client_accounts_inquiryId_key" ON "client_accounts"("inquiryId");

-- Deleting an inquiry must not delete a live client, so the link is simply cleared.
ALTER TABLE "client_accounts"
  ADD CONSTRAINT "client_accounts_inquiryId_fkey"
  FOREIGN KEY ("inquiryId") REFERENCES "project_inquiries"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
