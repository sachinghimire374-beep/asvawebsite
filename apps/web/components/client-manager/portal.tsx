'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArrowLeft,
  Building2,
  Globe,
  MessageSquarePlus,
  Pencil,
  UserCheck,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  CLIENT_ACCOUNT_STATUSES,
  CLIENT_ROLES,
  CLIENT_SITE_ENVIRONMENTS,
  CLIENT_SITE_STATUSES,
  clientManagerAccountUpdateSchema,
  clientSiteSchema,
  CONTROL_PANEL_PROVIDERS,
  LABELS,
  type ClientAccountStatus,
  type ClientManagerAccountUpdateInput,
  type ClientSiteInput,
  type ClientSiteStatus,
  type ClientUserRole,
} from '@asva/shared';
import {
  DataTable,
  FilterSelect,
  PageHeader,
  PaginationBar,
  SearchInput,
  StatCard,
  StatusBadge,
  useDebounced,
} from '@/components/admin/ui';
import { Button } from '@/components/ui/button';
import { Field, Input, Label, NativeSelect, Textarea } from '@/components/ui/form-controls';
import { Dialog, DialogContent, DialogHeader, DialogTrigger } from '@/components/ui/overlays';
import { Alert, Badge, Card, CardContent, Skeleton } from '@/components/ui/primitives';
import { api, apiPaged, ApiError } from '@/lib/api/client';
import { cn, formatDateTime, relativeTime } from '@/lib/utils';
import { useClientManagerAuth } from './auth';

/* ------------------------------------------------------------------ types */

interface ManagerSiteRow {
  id: string;
  accountId: string;
  name: string;
  primaryDomain: string;
  environment: string;
  status: string;
  panelProvider: string;
  panelUrl: string | null;
  panelUsername: string | null;
  notes: string | null;
  hasStoredPassword: boolean;
  hasWhmApiToken: boolean;
  panelSsoReady: boolean;
  updatedAt: string;
}

interface ManagerClientUserRow {
  id: string;
  email: string;
  name: string;
  role: ClientUserRole;
  isActive: boolean;
  hasPassword: boolean;
  lastLoginAt: string | null;
  siteAccess: { siteId: string; capabilities: string[] }[];
}

export interface ManagerActivityRow {
  id: string;
  kind: 'audit' | 'panel';
  action: string;
  actorName: string | null;
  actorEmail: string | null;
  targetType: string | null;
  targetId: string | null;
  client: { id: string; name: string; slug: string } | null;
  siteDomain: string | null;
  summary: string;
  metadata: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

interface ManagerClientSummary {
  id: string;
  name: string;
  slug: string;
  contactEmail: string | null;
  contactPhone: string | null;
  status: ClientAccountStatus;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  _count: { sites: number; users: number };
  sites: { id: string; name: string; primaryDomain: string; status: string }[];
}

interface ManagerClientDetail {
  id: string;
  name: string;
  slug: string;
  contactEmail: string | null;
  contactPhone: string | null;
  status: ClientAccountStatus;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  assignedManager: { id: string; name: string; email: string } | null;
  sites: ManagerSiteRow[];
  users: ManagerClientUserRow[];
  activities: ManagerActivityRow[];
}

interface ManagerDashboardData {
  generatedAt: string;
  summary: {
    totalClients: number;
    activeClients: number;
    suspendedClients: number;
    archivedClients: number;
    totalSites: number;
    liveSites: number;
    buildingSites: number;
    totalPortalUsers: number;
  };
  clientsByStatus: Record<string, number>;
  sitesByStatus: Record<string, number>;
  recentClients: ManagerClientSummary[];
  recentActivity: ManagerActivityRow[];
}

/* ------------------------------------------------------------------ dashboard */

export function ClientManagerDashboard() {
  const { user } = useClientManagerAuth();
  const { data, isLoading, error } = useQuery({
    queryKey: ['/client-manager/dashboard'],
    queryFn: () => api<ManagerDashboardData>('/client-manager/dashboard'),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Welcome back, ${user.name.split(' ')[0]}`}
        description="Overview of the client accounts and websites assigned to you."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/client-manager/clients">View all clients</Link>
          </Button>
        }
      />

      {error && <Alert variant="error">Could not load your manager dashboard.</Alert>}
      {isLoading && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      )}

      {data && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Assigned clients"
              value={data.summary.totalClients}
              icon={Building2}
              href="/client-manager/clients"
              hint={`${data.summary.activeClients} active · ${data.summary.suspendedClients} suspended`}
            />
            <StatCard
              label="Client websites"
              value={data.summary.totalSites}
              icon={Globe}
              href="/client-manager/clients"
              hint={`${data.summary.liveSites} live · ${data.summary.buildingSites} in development`}
            />
            <StatCard
              label="Active portal users"
              value={data.summary.totalPortalUsers}
              icon={UserCheck}
              href="/client-manager/clients"
              hint="Across your assigned accounts"
            />
            <StatCard
              label="Recent activity"
              value={data.recentActivity.length}
              icon={Activity}
              href="/client-manager/activity"
              hint="Latest audit & panel events"
            />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="font-semibold">Clients by status</h2>
              <ul className="mt-4 space-y-2.5">
                {CLIENT_ACCOUNT_STATUSES.map((status) => {
                  const count = data.clientsByStatus[status] ?? 0;
                  const total = data.summary.totalClients || 1;
                  return (
                    <li key={status}>
                      <Link
                        href={`/client-manager/clients?status=${status}`}
                        className="block rounded-md px-1 py-1 hover:bg-muted"
                      >
                        <div className="flex justify-between text-sm">
                          <span>{LABELS.clientAccountStatus[status]}</span>
                          <span className="tabular-nums text-muted-foreground">{count}</span>
                        </div>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                          <div className="h-full rounded-full bg-brand" style={{ width: `${(count / total) * 100}%` }} />
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Card>

            <Card className="p-5">
              <h2 className="font-semibold">Websites by status</h2>
              <ul className="mt-4 space-y-2.5">
                {CLIENT_SITE_STATUSES.map((status) => {
                  const count = data.sitesByStatus[status] ?? 0;
                  const total = data.summary.totalSites || 1;
                  return (
                    <li key={status} className="px-1 py-1">
                      <div className="flex justify-between text-sm">
                        <span>{LABELS.clientSiteStatus[status]}</span>
                        <span className="tabular-nums text-muted-foreground">{count}</span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-brand" style={{ width: `${(count / total) * 100}%` }} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold">Assigned clients</h2>
                <Link href="/client-manager/clients" className="text-xs text-primary hover:underline">
                  See all
                </Link>
              </div>
              {data.recentClients.length === 0 ? (
                <p className="mt-3 text-sm text-muted-foreground">No clients have been assigned to you yet.</p>
              ) : (
                <ul className="mt-3 divide-y">
                  {data.recentClients.map((client) => (
                    <li key={client.id}>
                      <Link
                        href={`/client-manager/clients/${client.id}`}
                        className="flex items-center justify-between gap-3 py-3 hover:bg-muted/40"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">{client.name}</span>
                          <span className="text-xs text-muted-foreground">
                            {client._count.sites} {client._count.sites === 1 ? 'website' : 'websites'} · {client._count.users}{' '}
                            {client._count.users === 1 ? 'user' : 'users'} · Updated {relativeTime(client.updatedAt)}
                          </span>
                        </span>
                        <StatusBadge
                          status={client.status}
                          label={LABELS.clientAccountStatus[client.status]}
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card className="p-5">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold">Recent activity</h2>
                <Link href="/client-manager/activity" className="text-xs text-primary hover:underline">
                  Full log
                </Link>
              </div>
              {data.recentActivity.length === 0 ? (
                <p className="mt-3 text-sm text-muted-foreground">No activity recorded for your assigned clients yet.</p>
              ) : (
                <ul className="mt-3 divide-y">
                  {data.recentActivity.map((item) => (
                    <li key={item.id} className="py-2.5 text-sm">
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-medium">{item.summary}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(item.createdAt)}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {item.client ? (
                          <Link href={`/client-manager/clients/${item.client.id}`} className="font-medium text-foreground hover:underline">
                            {item.client.name}
                          </Link>
                        ) : (
                          'Assigned client'
                        )}
                        {item.siteDomain ? ` (${item.siteDomain})` : ''} · by {item.actorName ?? item.actorEmail ?? 'system'}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ client list */

export function ClientManagerClientsList() {
  const router = useRouter();
  const params = useSearchParams();
  const [status, setStatus] = useState(params.get('status') ?? '');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const search = useDebounced(q);

  const query = { page, pageSize: 20, q: search, status: status || undefined };
  const { data, isLoading } = useQuery({
    queryKey: ['/client-manager/clients', query],
    queryFn: () => apiPaged<ManagerClientSummary>('/client-manager/clients', { query }),
    placeholderData: keepPreviousData,
  });

  const counts = ((data?.meta as { statusCounts?: Record<string, number> } | undefined)?.statusCounts ?? {}) as Record<string, number>;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Assigned clients"
        description="Client accounts assigned to you by an administrator."
      />

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Client status">
        {[{ value: '', label: 'All' }, ...CLIENT_ACCOUNT_STATUSES.map((s) => ({ value: s, label: LABELS.clientAccountStatus[s] }))].map((tab) => (
          <button
            key={tab.value || 'all'}
            type="button"
            role="tab"
            aria-selected={status === tab.value}
            onClick={() => {
              setStatus(tab.value);
              setPage(1);
            }}
            className={cn(
              'rounded-full border px-3 py-1 text-xs font-medium',
              status === tab.value ? 'border-foreground bg-foreground text-background' : 'bg-background hover:bg-muted',
            )}
          >
            {tab.label}
            {tab.value && counts[tab.value] !== undefined && <span className="ml-1.5 opacity-60">{counts[tab.value]}</span>}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchInput
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(1);
          }}
          placeholder="Search client name, slug, email or phone…"
        />
      </div>

      <DataTable
        rows={data?.data}
        loading={isLoading}
        onRowClick={(r) => router.push(`/client-manager/clients/${r.id}`)}
        rowHref={(r) => `/client-manager/clients/${r.id}`}
        empty="No assigned clients match these filters."
        columns={[
          {
            key: 'name',
            header: 'Client',
            cell: (r) => (
              <div>
                <p className="font-medium">{r.name}</p>
                <p className="text-xs text-muted-foreground">{r.slug}</p>
              </div>
            ),
          },
          {
            key: 'contact',
            header: 'Main contact',
            hideOnMobile: true,
            cell: (r) => (
              <div>
                <p className="text-sm">{r.contactEmail ?? '—'}</p>
                {r.contactPhone && <p className="text-xs text-muted-foreground">{r.contactPhone}</p>}
              </div>
            ),
          },
          {
            key: 'status',
            header: 'Status',
            cell: (r) => <StatusBadge status={r.status} label={LABELS.clientAccountStatus[r.status]} />,
          },
          {
            key: 'sites',
            header: 'Websites',
            cell: (r) => (
              <div>
                <span className="font-medium tabular-nums">{r._count.sites}</span>
                {r.sites[0] && <p className="text-xs text-muted-foreground">{r.sites[0].primaryDomain}</p>}
              </div>
            ),
          },
          {
            key: 'users',
            header: 'Portal users',
            hideOnMobile: true,
            cell: (r) => <span className="tabular-nums">{r._count.users}</span>,
          },
          {
            key: 'updated',
            header: 'Last updated',
            hideOnMobile: true,
            cell: (r) => <span className="whitespace-nowrap text-muted-foreground">{formatDateTime(r.updatedAt)}</span>,
          },
        ]}
      />
      <PaginationBar meta={data?.meta} onPage={setPage} />
    </div>
  );
}

/* ------------------------------------------------------------------ site edit dialog for manager */

function ManagerSiteEditDialog({
  clientId,
  site,
  onDone,
}: {
  clientId: string;
  site: ManagerSiteRow;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const form = useForm<ClientSiteInput>({
    resolver: zodResolver(clientSiteSchema),
    defaultValues: {
      name: site.name,
      primaryDomain: site.primaryDomain,
      environment: site.environment as 'PRODUCTION',
      status: site.status as 'LIVE',
      panelProvider: site.panelProvider as 'CPANEL',
      panelUrl: site.panelUrl,
      panelUsername: site.panelUsername,
      notes: site.notes,
    },
  });

  const save = useMutation({
    mutationFn: (values: ClientSiteInput) =>
      api(`/client-manager/clients/${clientId}/sites/${site.id}`, { method: 'PATCH', body: values }),
    onSuccess: () => {
      toast.success('Website updated.');
      setOpen(false);
      onDone();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not update the website.'),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Pencil className="size-3.5" aria-hidden />
          Edit website
        </Button>
      </DialogTrigger>
      <DialogContent wide>
        <DialogHeader
          title={`Edit website — ${site.primaryDomain}`}
          description="Update website status, domain, environment or client-visible notes."
        />
        <form className="space-y-4" onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="m-site-name" label="Website name" required error={form.formState.errors.name?.message}>
              <Input {...form.register('name')} />
            </Field>
            <Field id="m-site-domain" label="Primary domain" required error={form.formState.errors.primaryDomain?.message}>
              <Input {...form.register('primaryDomain')} />
            </Field>
            <Field id="m-site-env" label="Environment">
              <NativeSelect {...form.register('environment')}>
                {CLIENT_SITE_ENVIRONMENTS.map((e) => (
                  <option key={e} value={e}>
                    {LABELS.clientSiteEnvironment[e]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="m-site-status" label="Status">
              <NativeSelect {...form.register('status')}>
                {CLIENT_SITE_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {LABELS.clientSiteStatus[s]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="m-site-provider" label="Control panel">
              <NativeSelect {...form.register('panelProvider')}>
                {CONTROL_PANEL_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {LABELS.controlPanelProvider[p]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="m-site-user" label="Panel username" error={form.formState.errors.panelUsername?.message}>
              <Input {...form.register('panelUsername')} />
            </Field>
            <div className="sm:col-span-2">
              <Field id="m-site-url" label="Panel URL" error={form.formState.errors.panelUrl?.message}>
                <Input {...form.register('panelUrl')} />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field id="m-site-notes" label="Notes for the client">
                <Textarea rows={3} {...form.register('notes')} />
              </Field>
            </div>
          </div>
          <Button type="submit" loading={save.isPending}>
            Save website
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ client detail */

export function ClientManagerClientDetail({ clientId }: { clientId: string }) {
  const qc = useQueryClient();
  const [quickNote, setQuickNote] = useState('');
  const key = ['/client-manager/clients', clientId];

  const { data: client, isLoading, error } = useQuery({
    queryKey: key,
    queryFn: () => api<ManagerClientDetail>(`/client-manager/clients/${clientId}`),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['/client-manager/clients'] });
    void qc.invalidateQueries({ queryKey: ['/client-manager/dashboard'] });
    void qc.invalidateQueries({ queryKey: ['/client-manager/activity'] });
  };

  const form = useForm<ClientManagerAccountUpdateInput>({
    resolver: zodResolver(clientManagerAccountUpdateSchema),
  });
  const [initialised, setInitialised] = useState(false);
  if (client && !initialised) {
    form.reset({
      name: client.name,
      contactEmail: client.contactEmail,
      contactPhone: client.contactPhone,
      status: client.status,
      notes: client.notes,
    });
    setInitialised(true);
  }

  const updateClient = useMutation({
    mutationFn: (values: ClientManagerAccountUpdateInput) =>
      api<ManagerClientDetail>(`/client-manager/clients/${clientId}`, { method: 'PATCH', body: values }),
    onSuccess: (updated) => {
      qc.setQueryData(key, updated);
      toast.success('Client details saved.');
      refresh();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not update client details.'),
  });

  const addNote = useMutation({
    mutationFn: () =>
      api<ManagerClientDetail>(`/client-manager/clients/${clientId}/notes`, {
        method: 'POST',
        body: { note: quickNote },
      }),
    onSuccess: (updated) => {
      qc.setQueryData(key, updated);
      form.setValue('notes', updated.notes);
      setQuickNote('');
      toast.success('Note logged to client record.');
      refresh();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not add note.'),
  });

  if (isLoading) return <Skeleton className="h-96 w-full rounded-xl" />;
  if (error || !client) {
    return (
      <div className="space-y-4">
        <Link
          href="/client-manager/clients"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> Back to assigned clients
        </Link>
        <Alert variant="error">
          {error instanceof ApiError ? error.message : 'Client account not found or not assigned to you.'}
        </Alert>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Link
        href="/client-manager/clients"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Assigned clients
      </Link>

      <PageHeader
        title={client.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={client.status} label={LABELS.clientAccountStatus[client.status]} />
            <span className="text-muted-foreground">{client.slug}</span>
            <span className="text-xs text-muted-foreground">· Last updated {formatDateTime(client.updatedAt)}</span>
          </span>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6">
          <Card>
            <CardContent className="p-5">
              <h2 className="font-semibold">Client account details</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                Update contact information, account status or internal notes for this client.
              </p>
              <form
                className="mt-4 space-y-4"
                onSubmit={form.handleSubmit((v) => updateClient.mutate(v))}
                noValidate
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field id="cm-name" label="Client name" required error={form.formState.errors.name?.message}>
                    <Input {...form.register('name')} />
                  </Field>
                  <Field id="cm-status" label="Status" hint="Suspending signs out active portal users immediately.">
                    <NativeSelect {...form.register('status')}>
                      {CLIENT_ACCOUNT_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {LABELS.clientAccountStatus[s]}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                  <Field id="cm-email" label="Main contact email" error={form.formState.errors.contactEmail?.message}>
                    <Input type="email" {...form.register('contactEmail')} />
                  </Field>
                  <Field id="cm-phone" label="Contact phone" error={form.formState.errors.contactPhone?.message}>
                    <Input {...form.register('contactPhone')} />
                  </Field>
                  <div className="sm:col-span-2">
                    <Field id="cm-notes" label="Internal notes" hint="Visible to staff and client managers only.">
                      <Textarea rows={4} {...form.register('notes')} />
                    </Field>
                  </div>
                </div>
                <Button type="submit" loading={updateClient.isPending}>
                  Save changes
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-5">
              <h2 className="font-semibold">Websites ({client.sites.length})</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Websites associated with this client account.
              </p>
              {client.sites.length === 0 ? (
                <p className="mt-4 text-sm text-muted-foreground">No websites on this client account yet.</p>
              ) : (
                <ul className="mt-4 divide-y">
                  {client.sites.map((site) => (
                    <li key={site.id} className="flex flex-wrap items-start justify-between gap-3 py-3.5">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium">{site.name}</p>
                          <StatusBadge
                            status={site.status}
                            label={LABELS.clientSiteStatus[site.status as ClientSiteStatus]}
                          />
                          <Badge variant="secondary">
                            {LABELS.clientSiteEnvironment[site.environment as 'PRODUCTION']}
                          </Badge>
                          {site.panelSsoReady && <Badge variant="success">SSO ready</Badge>}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {site.primaryDomain} · {LABELS.controlPanelProvider[site.panelProvider as 'CPANEL']}
                          {site.panelUsername ? ` · ${site.panelUsername}` : ''}
                        </p>
                        {site.notes && <p className="mt-1 text-xs text-muted-foreground">{site.notes}</p>}
                      </div>
                      <ManagerSiteEditDialog clientId={client.id} site={site} onDone={refresh} />
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-5">
              <h2 className="font-semibold">Portal users ({client.users.length})</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Client users who can sign in to the Client Portal (/client) for this organisation.
              </p>
              {client.users.length === 0 ? (
                <p className="mt-4 text-sm text-muted-foreground">No portal users invited yet.</p>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-xs text-muted-foreground">
                        <th className="pb-2 font-medium">User</th>
                        <th className="pb-2 font-medium">Role</th>
                        <th className="pb-2 font-medium">Status</th>
                        <th className="pb-2 font-medium">Last sign-in</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {client.users.map((u) => (
                        <tr key={u.id}>
                          <td className="py-2.5 pr-3">
                            <p className="font-medium">{u.name}</p>
                            <p className="text-xs text-muted-foreground">{u.email}</p>
                          </td>
                          <td className="py-2.5 pr-3">
                            <Badge variant="secondary">{CLIENT_ROLES[u.role]?.name ?? u.role}</Badge>
                          </td>
                          <td className="py-2.5 pr-3">
                            {!u.isActive ? (
                              <Badge variant="danger">Deactivated</Badge>
                            ) : u.hasPassword ? (
                              <Badge variant="success">Active</Badge>
                            ) : (
                              <Badge variant="warning">Invite pending</Badge>
                            )}
                          </td>
                          <td className="py-2.5 text-xs text-muted-foreground">{formatDateTime(u.lastLoginAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="flex items-center gap-2 font-semibold">
              <MessageSquarePlus className="size-4 text-brand" aria-hidden />
              Log a client note
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Appends a timestamped note and records it in the activity log.
            </p>
            <form
              className="mt-3 space-y-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (quickNote.trim()) addNote.mutate();
              }}
            >
              <Label htmlFor="quick-note" className="sr-only">
                Note
              </Label>
              <Textarea
                id="quick-note"
                rows={3}
                value={quickNote}
                onChange={(e) => setQuickNote(e.target.value)}
                placeholder="Record a call summary, check-in or follow-up action…"
              />
              <Button type="submit" size="sm" loading={addNote.isPending} disabled={!quickNote.trim()}>
                Add note
              </Button>
            </form>
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">Client activity</h2>
              <Link
                href={`/client-manager/activity?clientId=${client.id}`}
                className="text-xs text-primary hover:underline"
              >
                Full log
              </Link>
            </div>
            {client.activities.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">No activity recorded yet.</p>
            ) : (
              <ol className="mt-3 space-y-3 border-l pl-4">
                {client.activities.slice(0, 12).map((act) => (
                  <li key={act.id} className="relative text-sm">
                    <span className="absolute -left-[1.3rem] top-1.5 size-2 rounded-full bg-primary" aria-hidden />
                    <p className="font-medium">{act.summary}</p>
                    {act.siteDomain && <p className="text-xs text-muted-foreground">Domain: {act.siteDomain}</p>}
                    <p className="text-xs text-muted-foreground">
                      {act.actorName ?? act.actorEmail ?? 'System'} · {relativeTime(act.createdAt)}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ activity log */

export function ClientManagerActivityLog() {
  const params = useSearchParams();
  const [clientId, setClientId] = useState(params.get('clientId') ?? '');
  const [type, setType] = useState<'all' | 'audit' | 'panel'>('all');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const search = useDebounced(q);

  const { data: clientsData } = useQuery({
    queryKey: ['/client-manager/clients', 'filter-options'],
    queryFn: () => apiPaged<ManagerClientSummary>('/client-manager/clients', { query: { page: 1, pageSize: 100 } }),
  });

  const query = {
    page,
    pageSize: 30,
    q: search || undefined,
    clientId: clientId || undefined,
    type,
    from: from || undefined,
    to: to || undefined,
  };

  const { data, isLoading } = useQuery({
    queryKey: ['/client-manager/activity', query],
    queryFn: () => apiPaged<ManagerActivityRow>('/client-manager/activity', { query }),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-4">
      <PageHeader
        title="Activity log"
        description="Audit events, manager updates and hosting panel access logs across your assigned clients."
      />

      <div className="flex flex-col flex-wrap gap-3 sm:flex-row sm:items-center">
        <SearchInput
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(1);
          }}
          placeholder="Search action, actor, client or domain…"
        />
        <FilterSelect
          label="Client"
          value={clientId}
          onChange={(v) => {
            setClientId(v);
            setPage(1);
          }}
          options={[
            { value: '', label: 'All assigned clients' },
            ...(clientsData?.data ?? []).map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
        <FilterSelect
          label="Source"
          value={type}
          onChange={(v) => {
            setType(v as 'all' | 'audit' | 'panel');
            setPage(1);
          }}
          options={[
            { value: 'all', label: 'All events' },
            { value: 'audit', label: 'Management & audit' },
            { value: 'panel', label: 'Panel access' },
          ]}
        />
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          From{' '}
          <Input
            type="date"
            className="h-9 w-auto"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setPage(1);
            }}
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          To{' '}
          <Input
            type="date"
            className="h-9 w-auto"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setPage(1);
            }}
          />
        </label>
      </div>

      <DataTable
        rows={data?.data}
        loading={isLoading}
        empty="No activity events match these filters."
        columns={[
          {
            key: 'when',
            header: 'When',
            cell: (r) => <span className="whitespace-nowrap text-muted-foreground">{formatDateTime(r.createdAt)}</span>,
          },
          {
            key: 'client',
            header: 'Client',
            cell: (r) =>
              r.client ? (
                <Link href={`/client-manager/clients/${r.client.id}`} className="font-medium text-primary hover:underline">
                  {r.client.name}
                </Link>
              ) : (
                '—'
              ),
          },
          {
            key: 'event',
            header: 'Event',
            cell: (r) => (
              <div>
                <p className="font-medium">{r.summary}</p>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <code>{r.action}</code>
                  {r.siteDomain && <span>· {r.siteDomain}</span>}
                </div>
              </div>
            ),
          },
          {
            key: 'actor',
            header: 'Actor',
            cell: (r) => (
              <div>
                <p className="text-sm">{r.actorName ?? r.actorEmail ?? 'System'}</p>
                {r.actorName && r.actorEmail && <p className="text-xs text-muted-foreground">{r.actorEmail}</p>}
              </div>
            ),
          },
          {
            key: 'kind',
            header: 'Source',
            hideOnMobile: true,
            cell: (r) => (
              <Badge variant={r.kind === 'panel' ? 'warning' : 'secondary'}>
                {r.kind === 'panel' ? 'Panel access' : 'Audit'}
              </Badge>
            ),
          },
          {
            key: 'details',
            header: 'Details',
            hideOnMobile: true,
            cell: (r) =>
              r.metadata ? (
                <code
                  className="block max-w-xs truncate text-xs text-muted-foreground"
                  title={JSON.stringify(r.metadata)}
                >
                  {JSON.stringify(r.metadata)}
                </code>
              ) : (
                '—'
              ),
          },
        ]}
      />
      <PaginationBar meta={data?.meta} onPage={setPage} />
    </div>
  );
}
