import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ClientSetPasswordForm } from '@/components/client/auth-forms';

export const metadata: Metadata = { title: 'Activate your account' };

export default function ClientAcceptInvitePage() {
  return (
    <Suspense>
      <ClientSetPasswordForm mode="invite" />
    </Suspense>
  );
}
