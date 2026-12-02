import type { Metadata } from 'next';
import { ForgotPasswordForm } from '@/components/admin/auth-forms';

export const metadata: Metadata = { title: 'Forgot password' };

export default function ClientManagerForgotPasswordPage() {
  return <ForgotPasswordForm portal="client-manager" />;
}
