import type { Metadata } from 'next';
import { ClientSupportForm } from '@/components/client/panels';

export const metadata: Metadata = { title: 'Get help' };

export default function ClientSupportPage() {
  return <ClientSupportForm />;
}
