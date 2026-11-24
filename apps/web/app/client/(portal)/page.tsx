import type { Metadata } from 'next';
import { ClientDashboard } from '@/components/client/panels';

export const metadata: Metadata = { title: 'Overview' };

export default function ClientOverviewPage() {
  return <ClientDashboard />;
}
