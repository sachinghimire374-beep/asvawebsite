import type { Metadata } from 'next';
import { SiteList } from '@/components/client/sites';

export const metadata: Metadata = { title: 'My websites' };

export default function ClientSitesPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">My websites</h1>
        <p className="mt-1 text-sm text-muted-foreground">The websites ASVA Innovation Lab manages for your account.</p>
      </div>
      <SiteList />
    </div>
  );
}
