import { ClientAuthGate } from '@/components/client/auth';
import { ClientShell } from '@/components/client/shell';

export default function ClientPortalLayout({ children }: { children: React.ReactNode }) {
  return (
    <ClientAuthGate>
      <ClientShell>{children}</ClientShell>
    </ClientAuthGate>
  );
}
