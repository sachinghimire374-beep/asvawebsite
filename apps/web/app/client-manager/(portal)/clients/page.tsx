import { Suspense } from 'react';
import { ClientManagerClientsList } from '@/components/client-manager/portal';

export default function ClientManagerClientsPage() {
  return (
    <Suspense>
      <ClientManagerClientsList />
    </Suspense>
  );
}
