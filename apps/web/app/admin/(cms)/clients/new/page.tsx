import { PERMISSIONS } from '@asva/shared';
import { RequirePermission } from '@/components/admin/auth';
import { NewClientAccount } from '@/components/admin/clients';

export const metadata = { title: 'New client' };

export default function NewClientPage() {
  return (
    <RequirePermission permission={PERMISSIONS.CLIENTS_MANAGE}>
      <NewClientAccount />
    </RequirePermission>
  );
}
