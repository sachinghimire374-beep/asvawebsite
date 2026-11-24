-- The outbox worker claims a message before handing it to the mail provider, so that the
-- network send happens outside the claiming transaction. SENDING marks a claimed message;
-- its `nextAttemptAt` holds a lease, and a claimed message whose lease has expired is
-- treated as abandoned (the worker crashed or was redeployed) and claimed again.
ALTER TYPE "EmailStatus" ADD VALUE 'SENDING' AFTER 'PENDING';
