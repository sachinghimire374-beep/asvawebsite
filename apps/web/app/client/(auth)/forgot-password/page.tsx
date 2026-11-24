import type { Metadata } from 'next';
import { ClientForgotPasswordForm } from '@/components/client/auth-forms';

export const metadata: Metadata = { title: 'Reset password' };

export default function ClientForgotPasswordPage() {
  return <ClientForgotPasswordForm />;
}
