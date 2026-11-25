import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoginForm } from '@/components/admin/auth-forms';

export const metadata: Metadata = { title: 'Sign in' };

export default function ClientManagerLoginPage() {
  return (
    <Suspense>
      <LoginForm portal="client-manager" />
    </Suspense>
  );
}
