import { Suspense } from 'react';
import { ClientManagerActivityLog } from '@/components/client-manager/portal';

export default function ClientManagerActivityPage() {
  return (
    <Suspense>
      <ClientManagerActivityLog />
    </Suspense>
  );
}
