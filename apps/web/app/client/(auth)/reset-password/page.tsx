import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ClientSetPasswordForm } from '@/components/client/auth-forms';

export const metadata: Metadata = { title: 'Choose a new password' };

export default function ClientResetPasswordPage() {
  return (
    <Suspense>
      <ClientSetPasswordForm mode="reset" />
    </Suspense>
  );
}
