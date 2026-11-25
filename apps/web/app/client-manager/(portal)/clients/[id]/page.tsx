import { ClientManagerClientDetail } from '@/components/client-manager/portal';

export default async function ClientManagerClientDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClientManagerClientDetail clientId={id} />;
}
