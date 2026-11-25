import type { Metadata } from 'next';
import { AdminProviders } from '@/components/admin/providers';

export const metadata: Metadata = {
  title: { default: 'Client Manager', template: '%s · ASVA Client Manager' },
  robots: { index: false, follow: false, nocache: true },
};

export default function ClientManagerRootLayout({ children }: { children: React.ReactNode }) {
  return <AdminProviders>{children}</AdminProviders>;
}
