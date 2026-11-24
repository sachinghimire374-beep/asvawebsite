'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  Copy,
  ExternalLink,
  Eye,
  Globe,
  KeyRound,
  Loader2,
  LockKeyhole,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { CLIENT_CAPABILITIES, LABELS, type ClientSiteSummary, type PanelSession } from '@asva/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/form-controls';
import { Dialog, DialogContent, DialogHeader, DialogTrigger } from '@/components/ui/overlays';
import { Alert, Badge, Card, CardContent, Skeleton } from '@/components/ui/primitives';
import { ApiError, clientApi } from '@/lib/api/client-portal';
import { cn } from '@/lib/utils';

const STATUS_VARIANT: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'secondary'> = {
  LIVE: 'success',
  BUILDING: 'info',
  MAINTENANCE: 'warning',
  SUSPENDED: 'danger',
  ARCHIVED: 'secondary',
};

function label(map: Record<string, string>, key: string) {
  return map[key] ?? key;
}

export function useSites() {
  return useQuery({ queryKey: ['client-sites'], queryFn: () => clientApi<ClientSiteSummary[]>('/sites') });
}

export function SiteStatus({ status }: { status: string }) {
  return <Badge variant={STATUS_VARIANT[status] ?? 'secondary'}>{label(LABELS.clientSiteStatus, status)}</Badge>;
}

/* ------------------------------------------------------------------ panel launch */

/**
 * Opens the hosting panel. The tab is opened synchronously on the click so the browser does not
 * treat it as a pop-up, then pointed at the one-time URL once the API returns it. A cPanel SSO
 * URL is single-use and short-lived, so it is never stored or put in the address bar of this tab.
 */
export function OpenPanelButton({ site, className }: { site: ClientSiteSummary; className?: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const allowed = site.capabilities.includes(CLIENT_CAPABILITIES.PANEL_LAUNCH);
  const configured = site.panelSsoAvailable || site.panelUrlAvailable;

  async function open() {
    setError(null);
    setPending(true);
    const tab = window.open('', '_blank', 'noopener,noreferrer');
    try {
      const session = await clientApi<PanelSession>(`/sites/${site.id}/panel-session`, { method: 'POST', body: {} });
      if (tab) tab.location.replace(session.url);
      else window.location.assign(session.url);
    } catch (e) {
      tab?.close();
      setError(e instanceof ApiError ? e.message : 'Could not open the control panel. Please try again.');
    } finally {
      setPending(false);
    }
  }

  if (!allowed) return null;

  return (
    <div className={className}>
      <Button onClick={() => void open()} loading={pending} disabled={!configured} className="w-full sm:w-auto">
        {!pending && <ExternalLink className="size-4" aria-hidden />}
        Open control panel
      </Button>
      {!configured && <p className="mt-2 text-xs text-muted-foreground">No control panel has been set up for this website yet.</p>}
      {site.panelSsoAvailable && configured && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheck className="size-3.5 text-emerald-600" aria-hidden />
          Opens with a one-time secure link — no password needed.
        </p>
      )}
      {error && (
        <Alert variant="error" className="mt-3">
          {error}
        </Alert>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ credential reveal */

interface Credentials {
  username: string;
  password: string;
  panelUrl: string | null;
  provider: string;
}

function CopyField({ label: fieldLabel, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret);
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{fieldLabel}</p>
      <div className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border bg-muted/50 px-2.5 py-2 font-mono text-sm">{shown ? value : '•'.repeat(12)}</code>
        {secret && (
          <Button type="button" variant="outline" size="icon" onClick={() => setShown((s) => !s)} aria-label={shown ? 'Hide' : 'Show'}>
            <Eye className="size-4" aria-hidden />
          </Button>
        )}
        <Button type="button" variant="outline" size="icon" onClick={() => void copy()} aria-label={`Copy ${fieldLabel}`}>
          <Copy className="size-4" aria-hidden />
        </Button>
      </div>
      {copied && <p className="mt-1 text-xs text-emerald-700">Copied.</p>}
    </div>
  );
}

/**
 * Owners only. The password is fetched on demand after re-entering the portal password, held in
 * component state for that dialog only, and never written to storage or a URL.
 */
export function RevealCredentialsDialog({ site }: { site: ClientSiteSummary }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<Credentials | null>(null);

  const reveal = useMutation({
    mutationFn: () => clientApi<Credentials>(`/sites/${site.id}/credentials`, { method: 'POST', body: { password, reason: reason || undefined } }),
    onSuccess: (data) => {
      setCredentials(data);
      setPassword('');
      setError(null);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : 'Could not reveal the credentials.'),
  });

  if (!site.capabilities.includes(CLIENT_CAPABILITIES.CREDENTIALS_REVEAL) || !site.hasStoredCredentials) return null;

  function close(next: boolean) {
    setOpen(next);
    if (!next) {
      // Drop the plaintext as soon as the dialog closes.
      setCredentials(null);
      setPassword('');
      setReason('');
      setError(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogTrigger asChild>
        <Button variant="outline" className="w-full sm:w-auto">
          <KeyRound className="size-4" aria-hidden />
          Show saved credentials
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader
          title="Saved panel credentials"
          description={`For ${site.primaryDomain}. Confirm your portal password to continue — this is recorded in the site's access log.`}
        />
        {credentials ? (
          <div className="space-y-4">
            <CopyField label="Username" value={credentials.username} />
            <CopyField label="Password" value={credentials.password} secret />
            {credentials.panelUrl && (
              <Button asChild variant="outline" className="w-full">
                <a href={credentials.panelUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-4" aria-hidden />
                  Open {label(LABELS.controlPanelProvider, credentials.provider)}
                </a>
              </Button>
            )}
            <Alert variant="warning">Do not share these credentials by email or chat. Close this window when you are done.</Alert>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              reveal.mutate();
            }}
          >
            <Field id="reveal-password" label="Your portal password" required>
              <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
            </Field>
            <Field id="reveal-reason" label="Reason (optional)" hint="Shown in the access log, e.g. “updating DNS records”.">
              <Textarea rows={2} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            {error && <Alert variant="error">{error}</Alert>}
            <Button type="submit" className="w-full" loading={reveal.isPending} disabled={!password}>
              <LockKeyhole className="size-4" aria-hidden />
              Reveal credentials
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ lists */

export function SiteCard({ site }: { site: ClientSiteSummary }) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate font-semibold">{site.name}</h3>
            <SiteStatus status={site.status} />
            {site.environment !== 'PRODUCTION' && <Badge variant="secondary">{label(LABELS.clientSiteEnvironment, site.environment)}</Badge>}
          </div>
          <a
            href={`https://${site.primaryDomain}`}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <Globe className="size-3.5" aria-hidden />
            {site.primaryDomain}
          </a>
          <p className="mt-2 text-xs text-muted-foreground">
            {label(LABELS.controlPanelProvider, site.panelProvider)}
            {site.lastAccessedAt && ` · last opened ${new Date(site.lastAccessedAt).toLocaleDateString()}`}
          </p>
        </div>
        <div className="flex shrink-0 flex-col gap-2 sm:items-end">
          <OpenPanelButton site={site} />
          <Button asChild variant="ghost" size="sm">
            <Link href={`/client/sites/${site.id}`}>
              Details
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function SiteList({ limit }: { limit?: number }) {
  const { data, isLoading, error } = useSites();

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-28 w-full rounded-xl" />
        ))}
      </div>
    );
  }
  if (error) {
    return <Alert variant="error">{error instanceof ApiError ? error.message : 'Could not load your websites.'}</Alert>;
  }
  if (!data?.length) {
    return (
      <div className="rounded-xl border border-dashed p-10 text-center">
        <AlertTriangle className="mx-auto size-7 text-muted-foreground" aria-hidden />
        <p className="mt-3 font-semibold">No websites yet</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Once ASVA Innovation Lab assigns a website to your account it will appear here. Get in touch if you expected to see one.
        </p>
      </div>
    );
  }

  const sites = limit ? data.slice(0, limit) : data;
  return (
    <div className={cn('space-y-3')}>
      {sites.map((site) => (
        <SiteCard key={site.id} site={site} />
      ))}
      {limit && data.length > limit && (
        <Button asChild variant="outline" className="w-full">
          <Link href="/client/sites">View all {data.length} websites</Link>
        </Button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ detail */

interface SiteDetail extends ClientSiteSummary {
  notes: string | null;
  activity: { id: string; action: string; actorEmail: string | null; reason: string | null; createdAt: string }[];
}

export function SiteDetailView({ siteId }: { siteId: string }) {
  const queryClient = useQueryClient();
  const { data: site, isLoading, error } = useQuery({
    queryKey: ['client-site', siteId],
    queryFn: () => clientApi<SiteDetail>(`/sites/${siteId}`),
  });

  if (isLoading) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (error || !site) {
    return <Alert variant="error">{error instanceof ApiError ? error.message : 'Could not load this website.'}</Alert>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-xl font-semibold">{site.name}</h1>
            <SiteStatus status={site.status} />
            <Badge variant="secondary">{label(LABELS.clientSiteEnvironment, site.environment)}</Badge>
          </div>
          <a
            href={`https://${site.primaryDomain}`}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <Globe className="size-3.5" aria-hidden />
            {site.primaryDomain}
          </a>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void queryClient.invalidateQueries({ queryKey: ['client-site', siteId] })}>
          <Loader2 className="size-4" aria-hidden />
          Refresh
        </Button>
      </div>

      <Card>
        <CardContent className="space-y-4 p-5">
          <div>
            <h2 className="font-semibold">Manage your website</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Your hosting control panel is {label(LABELS.controlPanelProvider, site.panelProvider)}. Use it for email accounts, files, backups and databases.
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <OpenPanelButton site={site} />
            <RevealCredentialsDialog site={site} />
          </div>
        </CardContent>
      </Card>

      {site.notes && (
        <Card>
          <CardContent className="p-5">
            <h2 className="font-semibold">Notes from ASVA</h2>
            <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground">{site.notes}</p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-5">
          <h2 className="font-semibold">Recent access</h2>
          <p className="mt-1 text-sm text-muted-foreground">Every time this website’s panel is opened it is recorded here.</p>
          {site.activity.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">Nothing yet.</p>
          ) : (
            <ul className="mt-4 divide-y text-sm">
              {site.activity.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
                  <span className="font-medium">{label(LABELS.panelAccessAction, entry.action)}</span>
                  <span className="text-muted-foreground">{entry.actorEmail}</span>
                  {entry.reason && <span className="w-full text-xs text-muted-foreground">{entry.reason}</span>}
                  <time dateTime={entry.createdAt} className="text-xs text-muted-foreground">
                    {new Date(entry.createdAt).toLocaleString()}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
