import type { Metadata } from 'next';
import { SiteDetailView } from '@/components/client/sites';

export const metadata: Metadata = { title: 'Website' };

export default async function ClientSitePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SiteDetailView siteId={id} />;
}
