
-- Interview scheduling for job applications, plus email outbox idempotency.
--
-- Additive and safe to apply to a populated database: no column is dropped and every
-- new column is nullable or has a default.

-- Interview mode (online meeting vs. physical location).
CREATE TYPE "InterviewMode" AS ENUM ('ONLINE', 'ONSITE');

-- The current schedule: exactly one per application.
CREATE TABLE "interviews" (
    "id" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kathmandu',
    "mode" "InterviewMode" NOT NULL,
    "meetingLink" TEXT,
    "location" TEXT,
    "instructions" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "rescheduleReason" TEXT,
    "scheduledById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "interviews_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "interviews_applicationId_key" ON "interviews"("applicationId");
CREATE INDEX "interviews_scheduledAt_idx" ON "interviews"("scheduledAt");

-- Superseded schedules, kept so the previous interview details stay auditable.
CREATE TABLE "interview_revisions" (
    "id" UUID NOT NULL,
    "interviewId" UUID NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL,
    "mode" "InterviewMode" NOT NULL,
    "meetingLink" TEXT,
    "location" TEXT,
    "instructions" TEXT,
    "version" INTEGER NOT NULL,
    "rescheduleReason" TEXT,
    "replacedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "interview_revisions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "interview_revisions_interviewId_idx" ON "interview_revisions"("interviewId");
CREATE UNIQUE INDEX "interview_revisions_interviewId_version_key" ON "interview_revisions"("interviewId", "version");

ALTER TABLE "interviews" ADD CONSTRAINT "interviews_applicationId_fkey"
    FOREIGN KEY ("applicationId") REFERENCES "job_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_scheduledById_fkey"
    FOREIGN KEY ("scheduledById") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "interview_revisions" ADD CONSTRAINT "interview_revisions_interviewId_fkey"
    FOREIGN KEY ("interviewId") REFERENCES "interviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Email outbox: idempotency key and a link back to the application it belongs to.
ALTER TABLE "email_messages" ADD COLUMN "dedupeKey" TEXT;
ALTER TABLE "email_messages" ADD COLUMN "applicationId" UUID;

CREATE UNIQUE INDEX "email_messages_dedupeKey_key" ON "email_messages"("dedupeKey");
CREATE INDEX "email_messages_applicationId_createdAt_idx" ON "email_messages"("applicationId", "createdAt");

ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_applicationId_fkey"
    FOREIGN KEY ("applicationId") REFERENCES "job_applications"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Two new permission keys ship with this feature: `applications.interview` and `email.retry`.
-- They are rows in "permissions" plus role grants, which the seed owns — run
-- `npm run db:sync-permissions` after this migration to create and grant them.
