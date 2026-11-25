-- Assigns a client account to a Client Manager (AdminUser).
-- Deleting the manager account leaves the client intact with assignedManagerId cleared.

ALTER TABLE "client_accounts" ADD COLUMN "assignedManagerId" UUID;

CREATE INDEX "client_accounts_assignedManagerId_status_idx" ON "client_accounts"("assignedManagerId", "status");

ALTER TABLE "client_accounts"
  ADD CONSTRAINT "client_accounts_assignedManagerId_fkey"
  FOREIGN KEY ("assignedManagerId") REFERENCES "admin_users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
