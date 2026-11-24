import type { Metadata } from 'next';
import { AdminProviders } from '@/components/admin/providers';

export const metadata: Metadata = {
  title: { default: 'Client portal', template: '%s · ASVA Client Portal' },
  robots: { index: false, follow: false, nocache: true },
};

/**
 * The portal reuses the query-client and toast providers, but nothing else from the admin app:
 * its session, its API client and its navigation are all separate.
 */
export default function ClientPortalRootLayout({ children }: { children: React.ReactNode }) {
  return <AdminProviders>{children}</AdminProviders>;
}
