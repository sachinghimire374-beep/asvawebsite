'use client';

/**
 * The handoff from the sales pipeline to the client portal.
 *
 * A won inquiry becomes an account + its first website + an invited OWNER in one request. Every
 * field is prefilled from the lead, because almost all of it was already typed once by the client;
 * the domain is the exception, since it is rarely known at enquiry time.
 */
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, Copy, ExternalLink, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  CLIENT_SITE_ENVIRONMENTS,
  CLIENT_SITE_STATUSES,
  inquiryConversionSchema,
  LABELS,
  PERMISSIONS,
  slugify,
  type InquiryConversionInput,
} from '@asva/shared';
import { useAuth } from '@/components/admin/auth';
import { Button } from '@/components/ui/button';
import { Checkbox, Field, Input, Label, NativeSelect } from '@/components/ui/form-controls';
import { Dialog, DialogContent, DialogHeader, DialogTrigger } from '@/components/ui/overlays';
import { Alert, Card } from '@/components/ui/primitives';
import { api, ApiError } from '@/lib/api/client';

interface Inquiry {
  id: string;
  status: string;
  fullName: string;
  email: string;
  companyName: string | null;
  existingUrl: string | null;
  clientAccount: { id: string; name: string; slug: string; _count: { sites: number } } | null;
}

/** Best guess at a domain from whatever the lead gave us; blank is fine, the admin fills it in. */
function guessDomain(url: string | null): string {
  if (!url) return '';
  try {
    return new URL(url.startsWith('http') ? url : `https://${url}`).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function ConvertInquiryCard({ inquiry, onConverted }: { inquiry: Inquiry; onConverted: () => void }) {
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ accountId: string; invitationLink?: string } | null>(null);

  // Provisioning creates a site as well as an account, so both permissions are required.
  const allowed = can(PERMISSIONS.CLIENTS_MANAGE) && can(PERMISSIONS.CLIENT_SITES_MANAGE);
  const organisation = inquiry.companyName?.trim() || inquiry.fullName;

  const form = useForm<InquiryConversionInput>({
    resolver: zodResolver(inquiryConversionSchema),
    defaultValues: {
      accountName: organisation,
      slug: slugify(organisation),
      siteName: `${organisation} website`,
      primaryDomain: guessDomain(inquiry.existingUrl),
      environment: 'PRODUCTION',
      siteStatus: 'BUILDING',
      ownerEmail: inquiry.email,
      ownerName: inquiry.fullName,
      skipInvitation: false,
      assignedManagerId: '',
    },
  });

  const { data: managers } = useQuery({
    queryKey: ['client-managers'],
    queryFn: () => api<{ id: string; name: string; email: string }[]>('/admin/clients/managers'),
    enabled: allowed && open,
  });

  const convert = useMutation({
    mutationFn: (values: InquiryConversionInput) =>
      api<{ account: { id: string }; invitationLink?: string }>(`/admin/clients/from-inquiry/${inquiry.id}`, { method: 'POST', body: values }),
    onSuccess: (data) => {
      setResult({ accountId: data.account.id, invitationLink: data.invitationLink });
      setOpen(false);
      toast.success('Client created and the owner invited.');
      onConverted();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not convert this inquiry.'),
  });

  // Already a client: show where it went instead of offering to do it again.
  if (inquiry.clientAccount) {
    const account = inquiry.clientAccount;
    return (
      <Card className="p-5">
        <h2 className="flex items-center gap-2 font-semibold">
          <Check className="size-4 text-emerald-600" aria-hidden /> Converted to client
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          This lead became <span className="font-medium text-foreground">{account.name}</span>, with {account._count.sites}{' '}
          {account._count.sites === 1 ? 'website' : 'websites'} in the portal.
        </p>
        <Button asChild variant="outline" size="sm" className="mt-3">
          <Link href={`/admin/clients/${account.id}`}>
            Open client account <ExternalLink className="size-4" aria-hidden />
          </Link>
        </Button>
      </Card>
    );
  }

  if (!allowed) return null;

  // Freshly converted, and the admin still needs the invitation link (email not configured).
  if (result?.invitationLink) {
    return (
      <Card className="p-5">
        <h2 className="font-semibold">Client created</h2>
        <Alert variant="warning" className="mt-3">
          No invitation email was sent. Give this single-use link to the client — it will not be shown again.
        </Alert>
        <div className="mt-3 flex items-center gap-2">
          <Input readOnly value={result.invitationLink} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void navigator.clipboard.writeText(result.invitationLink!).then(
                () => toast.success('Link copied.'),
                () => toast.error('Could not copy the link.'),
              );
            }}
          >
            <Copy className="size-4" aria-hidden /> Copy
          </Button>
        </div>
        <Button asChild variant="outline" size="sm" className="mt-3">
          <Link href={`/admin/clients/${result.accountId}`}>Open client account</Link>
        </Button>
      </Card>
    );
  }

  const isWon = inquiry.status === 'WON';

  return (
    <Card className="p-5">
      <h2 className="font-semibold">Hand over to the client portal</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {isWon
          ? 'Creates the client account, its first website and an owner login, then emails the invitation.'
          : 'Available once the lead is marked Won.'}
      </p>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button size="sm" className="mt-3" disabled={!isWon}>
            <UserPlus className="size-4" aria-hidden /> Convert to client
          </Button>
        </DialogTrigger>
        <DialogContent wide>
          <DialogHeader
            title="Convert to a portal client"
            description="Prefilled from the inquiry. The client sets their own password from the invitation — ASVA never sees it."
          />
          <form className="space-y-4" onSubmit={form.handleSubmit((v) => convert.mutate(v))} noValidate>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="c-account" label="Organisation" required error={form.formState.errors.accountName?.message}>
                <Input
                  {...form.register('accountName', {
                    // Keep the slug tracking the name until someone edits the slug by hand.
                    onChange: (e) => {
                      if (!form.getFieldState('slug').isDirty) form.setValue('slug', slugify(e.target.value));
                    },
                  })}
                />
              </Field>
              <Field id="c-slug" label="Slug" required hint="Used in portal URLs" error={form.formState.errors.slug?.message}>
                <Input {...form.register('slug')} />
              </Field>
              <Field id="c-site" label="Website name" required error={form.formState.errors.siteName?.message}>
                <Input {...form.register('siteName')} />
              </Field>
              <Field
                id="c-domain"
                label="Primary domain"
                required
                hint="No https://, e.g. example.com"
                error={form.formState.errors.primaryDomain?.message}
              >
                <Input {...form.register('primaryDomain')} placeholder="example.com" />
              </Field>
              <Field id="c-env" label="Environment">
                <NativeSelect {...form.register('environment')}>
                  {CLIENT_SITE_ENVIRONMENTS.map((e) => (
                    <option key={e} value={e}>
                      {LABELS.clientSiteEnvironment[e]}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field id="c-status" label="Website status" hint="“In development” lets them in before launch">
                <NativeSelect {...form.register('siteStatus')}>
                  {CLIENT_SITE_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {LABELS.clientSiteStatus[s]}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field id="c-owner-name" label="Owner name" required error={form.formState.errors.ownerName?.message}>
                <Input {...form.register('ownerName')} />
              </Field>
              <Field id="c-owner-email" label="Owner email" required error={form.formState.errors.ownerEmail?.message}>
                <Input type="email" {...form.register('ownerEmail')} />
              </Field>
              <div className="sm:col-span-2">
                <Field
                  id="c-manager"
                  label="Assigned Client Manager"
                  hint="Optional — assign a manager to look after this client."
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
              </div>
            </div>

            <label className="flex items-start gap-2.5 rounded-lg border bg-muted/20 p-3">
              <Checkbox
                checked={form.watch('skipInvitation') ?? false}
                onCheckedChange={(v) => form.setValue('skipInvitation', v === true)}
                id="c-skip"
              />
              <span className="text-sm">
                <Label htmlFor="c-skip" className="font-medium">
                  Don’t send the invitation email
                </Label>
                <span className="block text-xs text-muted-foreground">The link is shown once here instead, to pass on yourself.</span>
              </span>
            </label>

            <p className="text-xs text-muted-foreground">
              The owner can invite their own colleagues. You can add cPanel access to the website afterwards from the client account.
            </p>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={convert.isPending}>
                Create client <ArrowRight className="size-4" aria-hidden />
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
