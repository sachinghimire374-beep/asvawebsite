import { PERMISSIONS } from '@asva/shared';
import { RequirePermission } from '@/components/admin/auth';
import { ClientAccountDetailView } from '@/components/admin/clients';

export const metadata = { title: 'Client account' };

export default async function ClientDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <RequirePermission permission={PERMISSIONS.CLIENTS_MANAGE}>
      <ClientAccountDetailView accountId={id} />
    </RequirePermission>
  );
}
