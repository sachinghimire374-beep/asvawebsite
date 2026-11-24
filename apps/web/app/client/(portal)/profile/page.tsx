import type { Metadata } from 'next';
import { ClientProfile } from '@/components/client/panels';

export const metadata: Metadata = { title: 'My account' };

export default function ClientProfilePage() {
  return <ClientProfile />;
}
