import { PERMISSIONS } from '@asva/shared';
import { RequirePermission } from '@/components/admin/auth';
import { SiteAccessLogView } from '@/components/admin/clients';

export const metadata = { title: 'Panel access log' };

export default async function AccessLogPage({ params }: { params: Promise<{ id: string; siteId: string }> }) {
  const { id, siteId } = await params;
  return (
    <RequirePermission permission={PERMISSIONS.CLIENT_SITES_MANAGE}>
      <SiteAccessLogView accountId={id} siteId={siteId} />
    </RequirePermission>
  );
}
