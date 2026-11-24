-- Records which transport delivered each message (Resend or SMTP) and the provider's own
-- message id, so a delivery can be traced in the provider's dashboard from the admin panel.
ALTER TABLE "email_messages" ADD COLUMN "provider" TEXT;
ALTER TABLE "email_messages" ADD COLUMN "providerMessageId" TEXT;
