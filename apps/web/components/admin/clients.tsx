'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, KeyRound, Mail, Plus, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  CLIENT_ACCOUNT_STATUSES,
  CLIENT_ROLES,
  CLIENT_SITE_ENVIRONMENTS,
  CLIENT_SITE_STATUSES,
  CLIENT_USER_ROLES,
  clientAccountSchema,
  clientSiteSchema,
  clientSiteSecretsSchema,
  clientUserInviteSchema,
  CONTROL_PANEL_PROVIDERS,
  LABELS,
  PERMISSIONS,
  slugify,
  type ClientAccountInput,
  type ClientSiteInput,
  type ClientSiteSecretsInput,
  type ClientUserInviteInput,
  type ClientUserRole,
} from '@asva/shared';
import { Button } from '@/components/ui/button';
import { Checkbox, Field, Input, NativeSelect, Textarea } from '@/components/ui/form-controls';
import { ConfirmDialog, Dialog, DialogContent, DialogHeader, DialogTrigger } from '@/components/ui/overlays';
import { Alert, Badge, Card, CardContent, Skeleton } from '@/components/ui/primitives';
import { api, ApiError } from '@/lib/api/client';
import { useAuth } from './auth';
import { PageHeader, StatusBadge } from './ui';
import { ResourceList } from './resource';

/* ------------------------------------------------------------------ types */

interface ClientSiteRow {
  id: string;
  accountId: string;
  name: string;
  primaryDomain: string;
  environment: string;
  status: string;
  panelProvider: string;
  panelUrl: string | null;
  panelUsername: string | null;
  whmHost: string | null;
  whmUsername: string | null;
  notes: string | null;
  secretsUpdatedAt: string | null;
  hasStoredPassword: boolean;
  hasWhmApiToken: boolean;
  panelSsoReady: boolean;
}

interface ClientUserRow {
  id: string;
  email: string;
  name: string;
  role: ClientUserRole;
  isActive: boolean;
  hasPassword: boolean;
  lastLoginAt: string | null;
  siteAccess: { siteId: string; capabilities: string[] }[];
}

interface ClientAccountDetail {
  id: string;
  name: string;
  slug: string;
  contactEmail: string | null;
  contactPhone: string | null;
  status: string;
  notes: string | null;
  assignedManagerId: string | null;
  assignedManager: { id: string; name: string; email: string } | null;
  users: ClientUserRow[];
  sites: ClientSiteRow[];
  secretsConfigured: boolean;
}

interface ManagerOption {
  id: string;
  name: string;
  email: string;
}

/* ------------------------------------------------------------------ list */

export function ClientAccountsList() {
  return (
    <ResourceList<{
      id: string;
      name: string;
      slug: string;
      status: string;
      contactEmail: string | null;
      assignedManager?: { id: string; name: string; email: string } | null;
      _count?: { users: number; sites: number };
    }>
      title="Client accounts"
      description="Clients who can sign in to the portal and reach their website’s control panel."
      permission={PERMISSIONS.CLIENTS_MANAGE}
      endpoint="/admin/clients"
      createHref="/admin/clients/new"
      createLabel="New client"
      rowHref={(r) => `/admin/clients/${r.id}`}
      filters={[
        {
          name: 'status',
          label: 'Status',
          options: [{ value: '', label: 'All statuses' }, ...CLIENT_ACCOUNT_STATUSES.map((s) => ({ value: s, label: LABELS.clientAccountStatus[s] }))],
        },
      ]}
      canDelete={(r) => (r._count?.sites ?? 0) === 0 && (r._count?.users ?? 0) === 0}
      deleteLabel={(r) => r.name}
      columns={[
        {
          key: 'name',
          header: 'Client',
          cell: (r) => (
            <div>
              <p className="font-medium">{r.name}</p>
              <p className="text-xs text-muted-foreground">{r.contactEmail ?? r.slug}</p>
            </div>
          ),
        },
        { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} label={LABELS.clientAccountStatus[r.status as 'ACTIVE']} /> },
        {
          key: 'manager',
          header: 'Client manager',
          hideOnMobile: true,
          cell: (r) =>
            r.assignedManager ? (
              <div>
                <p className="text-sm font-medium">{r.assignedManager.name}</p>
                <p className="text-xs text-muted-foreground">{r.assignedManager.email}</p>
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">Unassigned</span>
            ),
        },
        { key: 'sites', header: 'Websites', cell: (r) => <span className="tabular-nums">{r._count?.sites ?? 0}</span> },
        { key: 'users', header: 'Portal users', hideOnMobile: true, cell: (r) => <span className="tabular-nums">{r._count?.users ?? 0}</span> },
      ]}
    />
  );
}

/* ------------------------------------------------------------------ account form (new + edit) */

function AccountFields({ form }: { form: ReturnType<typeof useForm<ClientAccountInput>> }) {
  const { data: managers } = useQuery({
    queryKey: ['client-managers'],
    queryFn: () => api<ManagerOption[]>('/admin/clients/managers'),
  });

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field id="client-name" label="Client name" required error={form.formState.errors.name?.message}>
        <Input
          {...form.register('name', {
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
              if (!form.formState.dirtyFields.slug) form.setValue('slug', slugify(e.target.value));
            },
          })}
        />
      </Field>
      <Field id="client-slug" label="Slug" required hint="Internal reference, lowercase." error={form.formState.errors.slug?.message}>
        <Input {...form.register('slug')} />
      </Field>
      <Field id="client-email" label="Main contact email" error={form.formState.errors.contactEmail?.message}>
        <Input type="email" {...form.register('contactEmail')} />
      </Field>
      <Field id="client-phone" label="Contact phone" error={form.formState.errors.contactPhone?.message}>
        <Input {...form.register('contactPhone')} />
      </Field>
      <Field id="client-status" label="Status" hint="Suspending signs out every portal user on this account.">
        <NativeSelect {...form.register('status')}>
          {CLIENT_ACCOUNT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {LABELS.clientAccountStatus[s]}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field
        id="client-manager"
        label="Assigned Client Manager"
        hint="Can view and manage this client in the Client Manager portal."
        error={form.formState.errors.assignedManagerId?.message}
      >
        <NativeSelect {...form.register('assignedManagerId')}>
          <option value="">Unassigned</option>
          {(managers ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.email})
            </option>
          ))}
        </NativeSelect>
      </Field>
      <div className="sm:col-span-2">
        <Field id="client-notes" label="Internal notes" hint="Never shown to the client.">
          <Textarea rows={3} {...form.register('notes')} />
        </Field>
      </div>
    </div>
  );
}

export function NewClientAccount() {
  const router = useRouter();
  const form = useForm<ClientAccountInput>({
    resolver: zodResolver(clientAccountSchema),
    defaultValues: { name: '', slug: '', contactEmail: null, contactPhone: null, status: 'ACTIVE', notes: null, assignedManagerId: '' },
  });
  const create = useMutation({
    mutationFn: (values: ClientAccountInput) => api<{ id: string }>('/admin/clients', { method: 'POST', body: values }),
    onSuccess: (account) => {
      toast.success('Client account created.');
      router.replace(`/admin/clients/${account.id}`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not create the client.'),
  });

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="New client" description="Create the account first, then add its websites and invite its users." />
      <Card>
        <CardContent className="p-5">
          <form className="space-y-5" onSubmit={form.handleSubmit((v) => create.mutate(v))} noValidate>
            <AccountFields form={form} />
            <div className="flex gap-2">
              <Button type="submit" loading={create.isPending}>
                Create client
              </Button>
              <Button type="button" variant="ghost" asChild>
                <Link href="/admin/clients">Cancel</Link>
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ site dialogs */

function SiteDialog({ accountId, site, onDone }: { accountId: string; site?: ClientSiteRow; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const form = useForm<ClientSiteInput>({
    resolver: zodResolver(clientSiteSchema),
    defaultValues: site
      ? {
          name: site.name,
          primaryDomain: site.primaryDomain,
          environment: site.environment as 'PRODUCTION',
          status: site.status as 'LIVE',
          panelProvider: site.panelProvider as 'CPANEL',
          panelUrl: site.panelUrl,
          panelUsername: site.panelUsername,
          notes: site.notes,
        }
      : { name: '', primaryDomain: '', environment: 'PRODUCTION', status: 'LIVE', panelProvider: 'CPANEL', panelUrl: null, panelUsername: null, notes: null },
  });

  const save = useMutation({
    mutationFn: (values: ClientSiteInput) =>
      site ? api(`/admin/clients/sites/${site.id}`, { method: 'PATCH', body: values }) : api(`/admin/clients/${accountId}/sites`, { method: 'POST', body: values }),
    onSuccess: () => {
      toast.success(site ? 'Website updated.' : 'Website added.');
      setOpen(false);
      onDone();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save the website.'),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {site ? (
          <Button variant="ghost" size="sm">
            Edit
          </Button>
        ) : (
          <Button size="sm">
            <Plus className="size-4" aria-hidden />
            Add website
          </Button>
        )}
      </DialogTrigger>
      <DialogContent wide>
        <DialogHeader title={site ? 'Edit website' : 'Add a website'} description="What the client sees in their portal, and where its control panel lives." />
        <form className="space-y-4" onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="site-name" label="Website name" required error={form.formState.errors.name?.message}>
              <Input {...form.register('name')} />
            </Field>
            <Field id="site-domain" label="Primary domain" required hint="No https://, e.g. example.com" error={form.formState.errors.primaryDomain?.message}>
              <Input {...form.register('primaryDomain')} />
            </Field>
            <Field id="site-env" label="Environment">
              <NativeSelect {...form.register('environment')}>
                {CLIENT_SITE_ENVIRONMENTS.map((e) => (
                  <option key={e} value={e}>
                    {LABELS.clientSiteEnvironment[e]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="site-status" label="Status">
              <NativeSelect {...form.register('status')}>
                {CLIENT_SITE_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {LABELS.clientSiteStatus[s]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="site-provider" label="Control panel">
              <NativeSelect {...form.register('panelProvider')}>
                {CONTROL_PANEL_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {LABELS.controlPanelProvider[p]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="site-panel-user" label="Panel username" hint="The cPanel account name. Required for one-time sign-in." error={form.formState.errors.panelUsername?.message}>
              <Input {...form.register('panelUsername')} />
            </Field>
            <div className="sm:col-span-2">
              <Field
                id="site-panel-url"
                label="Panel URL"
                hint="Used when no one-time sign-in is available, e.g. https://example.com:2083"
                error={form.formState.errors.panelUrl?.message}
              >
                <Input {...form.register('panelUrl')} />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field id="site-notes" label="Notes for the client" hint="Shown in the client portal.">
                <Textarea rows={3} {...form.register('notes')} />
              </Field>
            </div>
          </div>
          <Button type="submit" loading={save.isPending}>
            {site ? 'Save website' : 'Add website'}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Secrets are write-only: the dialog never receives a stored value, it only reports whether one
 * is set. Submitting an empty field leaves the existing secret untouched.
 */
function SecretsDialog({ site, encryptionReady, onDone }: { site: ClientSiteRow; encryptionReady: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const form = useForm<ClientSiteSecretsInput>({
    resolver: zodResolver(clientSiteSecretsSchema),
    defaultValues: { panelPassword: '', whmHost: site.whmHost ?? '', whmUsername: site.whmUsername ?? '', whmApiToken: '' },
  });

  const save = useMutation({
    mutationFn: (values: ClientSiteSecretsInput) => {
      // Only send the fields the admin actually filled in, so blanks never clear a stored secret.
      const body: Record<string, unknown> = {};
      if (values.panelPassword) body.panelPassword = values.panelPassword;
      if (values.whmApiToken) body.whmApiToken = values.whmApiToken;
      if (values.whmHost !== undefined) body.whmHost = values.whmHost;
      if (values.whmUsername !== undefined) body.whmUsername = values.whmUsername;
      return api(`/admin/clients/sites/${site.id}/secrets`, { method: 'PUT', body });
    },
    onSuccess: () => {
      toast.success('Credentials stored, encrypted.');
      form.reset({ panelPassword: '', whmHost: site.whmHost ?? '', whmUsername: site.whmUsername ?? '', whmApiToken: '' });
      setOpen(false);
      onDone();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not store the credentials.'),
  });

  const clear = useMutation({
    mutationFn: () => api(`/admin/clients/sites/${site.id}/secrets`, { method: 'PUT', body: { clear: true } }),
    onSuccess: () => {
      toast.success('Stored credentials removed.');
      setOpen(false);
      onDone();
    },
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <KeyRound className="size-4" aria-hidden />
          Credentials
        </Button>
      </DialogTrigger>
      <DialogContent wide>
        <DialogHeader
          title={`Panel credentials — ${site.primaryDomain}`}
          description="Stored encrypted and never shown again. Leave a field blank to keep what is already saved."
        />
        {!encryptionReady && (
          <Alert variant="error" className="mb-4">
            CLIENT_SECRET_ENCRYPTION_KEY is not configured on the API, so credentials cannot be stored. Generate one with <code>openssl rand -base64 32</code>.
          </Alert>
        )}
        <form className="space-y-4" onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
          <Field
            id="secret-panel-password"
            label="Panel password"
            hint={site.hasStoredPassword ? 'A password is saved. Enter a new one to replace it.' : 'Lets account owners reveal the credentials in the portal.'}
          >
            <Input type="password" autoComplete="new-password" {...form.register('panelPassword')} />
          </Field>

          <div className="rounded-lg border bg-muted/30 p-4">
            <p className="flex items-center gap-2 text-sm font-medium">
              <ShieldCheck className="size-4 text-emerald-600" aria-hidden />
              One-time sign-in (cPanel / WHM)
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              With a WHM API token the portal mints a single-use cPanel link, so the client never needs the password at all.
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <Field id="secret-whm-host" label="WHM host" hint="e.g. server1.yourhost.com">
                <Input {...form.register('whmHost')} />
              </Field>
              <Field id="secret-whm-user" label="WHM username" hint="Usually root or a reseller account.">
                <Input {...form.register('whmUsername')} />
              </Field>
              <div className="sm:col-span-2">
                <Field id="secret-whm-token" label="WHM API token" hint={site.hasWhmApiToken ? 'A token is saved. Enter a new one to replace it.' : undefined}>
                  <Input type="password" autoComplete="off" {...form.register('whmApiToken')} />
                </Field>
              </div>
            </div>
          </div>

          {form.formState.errors.root && <Alert variant="error">{form.formState.errors.root.message}</Alert>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={save.isPending} disabled={!encryptionReady}>
              Save credentials
            </Button>
            {(site.hasStoredPassword || site.hasWhmApiToken) && (
              <ConfirmDialog
                trigger={
                  <Button type="button" variant="outline">
                    Remove stored credentials
                  </Button>
                }
                title="Remove stored credentials?"
                description={`Clients will no longer be able to reveal credentials or use one-time sign-in for ${site.primaryDomain}.`}
                confirmLabel="Remove"
                onConfirm={() => clear.mutateAsync()}
              />
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ user dialogs */

function InviteUserDialog({ accountId, onDone }: { accountId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const form = useForm<ClientUserInviteInput>({ resolver: zodResolver(clientUserInviteSchema), defaultValues: { email: '', name: '', role: 'MANAGER' } });

  const invite = useMutation({
    mutationFn: (values: ClientUserInviteInput) => api<{ invitationLink?: string }>(`/admin/clients/${accountId}/users`, { method: 'POST', body: values }),
    onSuccess: (user) => {
      toast.success('Invitation sent.');
      form.reset();
      onDone();
      // Shown only when email is not configured, so onboarding is still possible.
      if (user.invitationLink) setLink(user.invitationLink);
      else setOpen(false);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not invite the user.'),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setLink(null);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="size-4" aria-hidden />
          Invite user
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader title="Invite a portal user" description="They receive an email with a single-use link to set their own password." />
        {link ? (
          <div className="space-y-3">
            <Alert variant="warning">Email is not configured on this deployment, so send this link to the client yourself. It expires in 72 hours.</Alert>
            <code className="block overflow-x-auto rounded-md border bg-muted/50 p-2.5 text-xs">{link}</code>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={form.handleSubmit((v) => invite.mutate(v))} noValidate>
            <Field id="invite-name" label="Full name" required error={form.formState.errors.name?.message}>
              <Input {...form.register('name')} />
            </Field>
            <Field id="invite-email" label="Email" required error={form.formState.errors.email?.message}>
              <Input type="email" {...form.register('email')} />
            </Field>
            <Field id="invite-role" label="Role">
              <NativeSelect {...form.register('role')}>
                {CLIENT_USER_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {CLIENT_ROLES[r].name} — {CLIENT_ROLES[r].description}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Button type="submit" loading={invite.isPending}>
              Send invitation
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Owners already see every site on the account, so per-site grants only apply to the other roles. */
function SiteAccessDialog({ user, sites, onDone }: { user: ClientUserRow; sites: ClientSiteRow[]; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const granted = new Set(user.siteAccess.map((a) => a.siteId));

  const grant = useMutation({
    mutationFn: (siteId: string) => api(`/admin/clients/users/${user.id}/site-access`, { method: 'PUT', body: { siteId, capabilities: [] } }),
    onSuccess: onDone,
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not change access.'),
  });
  const revoke = useMutation({
    mutationFn: (siteId: string) => api(`/admin/clients/users/${user.id}/site-access/${siteId}`, { method: 'DELETE' }),
    onSuccess: onDone,
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not change access.'),
  });

  if (user.role === 'OWNER') {
    return <span className="text-xs text-muted-foreground">All websites</span>;
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          {granted.size} of {sites.length}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader title={`Website access — ${user.name}`} description={`What this ${CLIENT_ROLES[user.role].name.toLowerCase()} can see in the portal.`} />
        {sites.length === 0 ? (
          <p className="text-sm text-muted-foreground">Add a website to this account first.</p>
        ) : (
          <ul className="space-y-2">
            {sites.map((site) => (
              <li key={site.id} className="flex items-center gap-3 rounded-md border p-3">
                <Checkbox
                  id={`access-${user.id}-${site.id}`}
                  checked={granted.has(site.id)}
                  onCheckedChange={(checked) => (checked ? grant.mutate(site.id) : revoke.mutate(site.id))}
                />
                <label htmlFor={`access-${user.id}-${site.id}`} className="min-w-0 flex-1 cursor-pointer">
                  <span className="block truncate text-sm font-medium">{site.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{site.primaryDomain}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ detail page */

export function ClientAccountDetailView({ accountId }: { accountId: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const { can } = useAuth();
  const canManageSecrets = can(PERMISSIONS.CLIENT_SECRETS_MANAGE);
  const canManageSites = can(PERMISSIONS.CLIENT_SITES_MANAGE);

  const { data: account, isLoading, error } = useQuery({
    queryKey: ['client-account', accountId],
    queryFn: () => api<ClientAccountDetail>(`/admin/clients/${accountId}`),
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: ['client-account', accountId] });

  const form = useForm<ClientAccountInput>({ resolver: zodResolver(clientAccountSchema) });
  const [initialised, setInitialised] = useState(false);
  if (account && !initialised) {
    form.reset({
      name: account.name,
      slug: account.slug,
      contactEmail: account.contactEmail,
      contactPhone: account.contactPhone,
      status: account.status as 'ACTIVE',
      notes: account.notes,
      assignedManagerId: account.assignedManagerId ?? '',
    });
    setInitialised(true);
  }

  const save = useMutation({
    mutationFn: (values: ClientAccountInput) => api(`/admin/clients/${accountId}`, { method: 'PATCH', body: values }),
    onSuccess: () => {
      toast.success('Client saved.');
      refresh();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save the client.'),
  });

  const remove = useMutation({
    mutationFn: () => api(`/admin/clients/${accountId}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Client deleted.');
      router.replace('/admin/clients');
    },
  });

  const updateUser = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api(`/admin/clients/users/${id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      toast.success('Portal user updated.');
      refresh();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not update the user.'),
  });

  const resend = useMutation({
    mutationFn: (id: string) => api<{ message: string; link?: string }>(`/admin/clients/users/${id}/resend-link`, { method: 'POST' }),
    onSuccess: (r) => toast.success(r.link ? `Email is not configured — link: ${r.link}` : r.message),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not send the link.'),
  });

  const removeUser = useMutation({
    mutationFn: (id: string) => api(`/admin/clients/users/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Portal user deleted.');
      refresh();
    },
  });

  const removeSite = useMutation({
    mutationFn: (id: string) => api(`/admin/clients/sites/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Website removed.');
      refresh();
    },
  });

  if (isLoading) return <Skeleton className="h-96 w-full rounded-xl" />;
  if (error || !account) return <Alert variant="error">{error instanceof ApiError ? error.message : 'Could not load this client.'}</Alert>;

  return (
    <div className="space-y-6">
      <PageHeader
        title={account.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={account.status} label={LABELS.clientAccountStatus[account.status as 'ACTIVE']} />
            <span className="text-muted-foreground">{account.slug}</span>
            {account.assignedManager && (
              <Badge variant="secondary">Manager: {account.assignedManager.name}</Badge>
            )}
          </span>
        }
        actions={
          <ConfirmDialog
            trigger={
              <Button variant="outline">
                <Trash2 className="size-4" aria-hidden />
                Delete client
              </Button>
            }
            title={`Delete ${account.name}?`}
            description="This removes the account, its portal users, its websites and every stored credential. Archive it instead if you may need it again."
            confirmLabel="Delete permanently"
            onConfirm={() => remove.mutateAsync()}
          />
        }
      />

      <Card>
        <CardContent className="p-5">
          <h2 className="font-semibold">Account details</h2>
          <form className="mt-4 space-y-5" onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
            <AccountFields form={form} />
            <Button type="submit" loading={save.isPending}>
              Save changes
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* ------------------------------------------------- websites */}
      <Card>
        <CardContent className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Websites</h2>
              <p className="mt-1 text-sm text-muted-foreground">What this client sees and manages through the portal.</p>
            </div>
            {canManageSites && <SiteDialog accountId={accountId} onDone={refresh} />}
          </div>

          {!account.secretsConfigured && (
            <Alert variant="warning" className="mt-4">
              <span className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                The API has no CLIENT_SECRET_ENCRYPTION_KEY, so panel credentials cannot be stored. Clients can still open a panel URL manually.
              </span>
            </Alert>
          )}

          {account.sites.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">No websites yet.</p>
          ) : (
            <ul className="mt-4 divide-y">
              {account.sites.map((site) => (
                <li key={site.id} className="flex flex-wrap items-start justify-between gap-3 py-3.5">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium">{site.name}</p>
                      <StatusBadge status={site.status} label={LABELS.clientSiteStatus[site.status as 'LIVE']} />
                      {site.environment !== 'PRODUCTION' && <Badge variant="secondary">{LABELS.clientSiteEnvironment[site.environment as 'STAGING']}</Badge>}
                      {site.panelSsoReady ? (
                        <Badge variant="success">One-time sign-in ready</Badge>
                      ) : (
                        site.panelProvider === 'CPANEL' && <Badge variant="secondary">Manual sign-in</Badge>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {site.primaryDomain} · {LABELS.controlPanelProvider[site.panelProvider as 'CPANEL']}
                      {site.panelUsername && ` · ${site.panelUsername}`}
                      {site.hasStoredPassword && ' · password stored'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {canManageSecrets && <SecretsDialog site={site} encryptionReady={account.secretsConfigured} onDone={refresh} />}
                    {canManageSites && (
                      <>
                        <Button variant="ghost" size="sm" asChild>
                          <Link href={`/admin/clients/${accountId}/sites/${site.id}/access-log`}>
                            <ExternalLink className="size-4" aria-hidden />
                            Access log
                          </Link>
                        </Button>
                        <SiteDialog accountId={accountId} site={site} onDone={refresh} />
                        <ConfirmDialog
                          trigger={
                            <Button variant="ghost" size="sm" aria-label={`Remove ${site.name}`}>
                              <Trash2 className="size-4" aria-hidden />
                            </Button>
                          }
                          title={`Remove ${site.name}?`}
                          description="The website, its stored credentials and its access grants are deleted. The hosting itself is untouched."
                          confirmLabel="Remove"
                          onConfirm={() => removeSite.mutateAsync(site.id)}
                        />
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* ------------------------------------------------- portal users */}
      <Card>
        <CardContent className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Portal users</h2>
              <p className="mt-1 text-sm text-muted-foreground">People who can sign in at /client. Owners see every website on the account.</p>
            </div>
            <InviteUserDialog accountId={accountId} onDone={refresh} />
          </div>

          {account.users.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">Nobody has been invited yet.</p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="pb-2 font-medium">User</th>
                    <th className="pb-2 font-medium">Role</th>
                    <th className="pb-2 font-medium">Websites</th>
                    <th className="pb-2 font-medium">Status</th>
                    <th className="pb-2" />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {account.users.map((user) => (
                    <tr key={user.id}>
                      <td className="py-3 pr-3">
                        <p className="font-medium">{user.name}</p>
                        <p className="text-xs text-muted-foreground">{user.email}</p>
                      </td>
                      <td className="py-3 pr-3">
                        <NativeSelect
                          aria-label={`Role for ${user.name}`}
                          value={user.role}
                          className="h-8 w-auto text-[13px]"
                          onChange={(e) => updateUser.mutate({ id: user.id, body: { role: e.target.value } })}
                        >
                          {CLIENT_USER_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {CLIENT_ROLES[r].name}
                            </option>
                          ))}
                        </NativeSelect>
                      </td>
                      <td className="py-3 pr-3">
                        <SiteAccessDialog user={user} sites={account.sites} onDone={refresh} />
                      </td>
                      <td className="py-3 pr-3">
                        {!user.isActive ? (
                          <Badge variant="danger">Deactivated</Badge>
                        ) : user.hasPassword ? (
                          <Badge variant="success">Active</Badge>
                        ) : (
                          <Badge variant="warning">Invite pending</Badge>
                        )}
                      </td>
                      <td className="py-3">
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="sm" onClick={() => resend.mutate(user.id)} loading={resend.isPending}>
                            <Mail className="size-4" aria-hidden />
                            {user.hasPassword ? 'Reset link' : 'Resend invite'}
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => updateUser.mutate({ id: user.id, body: { isActive: !user.isActive } })}>
                            {user.isActive ? 'Deactivate' : 'Reactivate'}
                          </Button>
                          <ConfirmDialog
                            trigger={
                              <Button variant="ghost" size="sm" aria-label={`Delete ${user.name}`}>
                                <Trash2 className="size-4" aria-hidden />
                              </Button>
                            }
                            title={`Delete ${user.name}?`}
                            description="Their portal login and site access are removed. Deactivating keeps the record and the access history."
                            confirmLabel="Delete"
                            onConfirm={() => removeUser.mutateAsync(user.id)}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ access log */

interface AccessLogRow {
  id: string;
  action: string;
  actorEmail: string | null;
  siteDomain: string | null;
  reason: string | null;
  detail: string | null;
  ipAddress: string | null;
  createdAt: string;
}

export function SiteAccessLogView({ accountId, siteId }: { accountId: string; siteId: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['client-site-access-log', siteId],
    queryFn: () => api<AccessLogRow[]>(`/admin/clients/sites/${siteId}/access-log`, { query: { pageSize: 100 } }),
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Panel access log" description="Every time a client opened this website’s control panel or revealed its credentials." />
      <Button variant="ghost" size="sm" asChild>
        <Link href={`/admin/clients/${accountId}`}>Back to client</Link>
      </Button>
      {isLoading && <Skeleton className="h-64 w-full rounded-xl" />}
      {error && <Alert variant="error">{error instanceof ApiError ? error.message : 'Could not load the access log.'}</Alert>}
      {data && data.length === 0 && <p className="text-sm text-muted-foreground">No access recorded yet.</p>}
      {data && data.length > 0 && (
        <Card>
          <CardContent className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="p-3 font-medium">When</th>
                  <th className="p-3 font-medium">Action</th>
                  <th className="p-3 font-medium">Who</th>
                  <th className="p-3 font-medium">Reason</th>
                  <th className="p-3 font-medium">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.map((row) => (
                  <tr key={row.id}>
                    <td className="p-3 whitespace-nowrap text-muted-foreground">{new Date(row.createdAt).toLocaleString()}</td>
                    <td className="p-3">{LABELS.panelAccessAction[row.action as 'SESSION_CREATED'] ?? row.action}</td>
                    <td className="p-3">{row.actorEmail}</td>
                    <td className="p-3 text-muted-foreground">{row.reason ?? row.detail ?? '—'}</td>
                    <td className="p-3 text-muted-foreground">{row.ipAddress ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
