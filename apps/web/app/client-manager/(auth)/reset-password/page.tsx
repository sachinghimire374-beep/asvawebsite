import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SetPasswordForm } from '@/components/admin/auth-forms';

export const metadata: Metadata = { title: 'Reset password' };

export default function ClientManagerResetPasswordPage() {
  return (
    <Suspense>
      <SetPasswordForm mode="reset" portal="client-manager" />
    </Suspense>
  );
}
