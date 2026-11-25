import { ClientManagerAuthGate } from '@/components/client-manager/auth';
import { ClientManagerShell } from '@/components/client-manager/shell';

export default function ClientManagerPortalLayout({ children }: { children: React.ReactNode }) {
  return (
    <ClientManagerAuthGate>
      <ClientManagerShell>{children}</ClientManagerShell>
    </ClientManagerAuthGate>
  );
}
