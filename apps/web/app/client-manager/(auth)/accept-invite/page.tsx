import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SetPasswordForm } from '@/components/admin/auth-forms';

export const metadata: Metadata = { title: 'Accept invitation' };

export default function ClientManagerAcceptInvitePage() {
  return (
    <Suspense>
      <SetPasswordForm mode="invite" portal="client-manager" />
    </Suspense>
  );
}
