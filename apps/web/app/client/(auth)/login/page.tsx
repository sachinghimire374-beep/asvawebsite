import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ClientLoginForm } from '@/components/client/auth-forms';

export const metadata: Metadata = { title: 'Sign in' };

export default function ClientLoginPage() {
  return (
    <Suspense>
      <ClientLoginForm />
    </Suspense>
  );
}
