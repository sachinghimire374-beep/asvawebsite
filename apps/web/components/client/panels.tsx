'use client';

import { useMutation } from '@tanstack/react-query';
import { zodResolver } from '@hookform/resolvers/zod';
import { Globe, LifeBuoy, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  changePasswordSchema,
  CLIENT_CAPABILITIES,
  CLIENT_ROLES,
  clientSupportRequestSchema,
  updateProfileSchema,
  type ChangePasswordInput,
  type ClientSupportRequestInput,
  type UpdateProfileInput,
} from '@asva/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, NativeSelect, Textarea } from '@/components/ui/form-controls';
import { Alert, Card, CardContent } from '@/components/ui/primitives';
import { ApiError, clientApi } from '@/lib/api/client-portal';
import { useClientAuth } from './auth';
import { SiteList, useSites } from './sites';

/* ------------------------------------------------------------------ dashboard */

export function ClientDashboard() {
  const { user } = useClientAuth();
  const { data: sites } = useSites();
  const live = sites?.filter((s) => s.status === 'LIVE').length ?? 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Welcome back, {user.name.split(' ')[0]}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {user.account.name} · you are signed in as {CLIENT_ROLES[user.role].name.toLowerCase()}.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="p-5">
            <p className="text-xs font-medium text-muted-foreground">Websites</p>
            <p className="mt-1 text-2xl font-semibold">{sites?.length ?? '—'}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-xs font-medium text-muted-foreground">Live</p>
            <p className="mt-1 text-2xl font-semibold">{sites ? live : '—'}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-xs font-medium text-muted-foreground">Your access</p>
            <p className="mt-1 text-sm font-medium">{CLIENT_ROLES[user.role].name}</p>
            <p className="mt-1 text-xs text-muted-foreground">{CLIENT_ROLES[user.role].description}</p>
          </CardContent>
        </Card>
      </div>

      <section>
        <h2 className="mb-3 flex items-center gap-2 font-semibold">
          <Globe className="size-4 text-brand" aria-hidden />
          Your websites
        </h2>
        <SiteList limit={3} />
      </section>

      <Card>
        <CardContent className="flex items-start gap-3 p-5">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-emerald-600" aria-hidden />
          <div>
            <p className="font-medium">Your hosting passwords stay with us</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Where your hosting supports it, the portal signs you into the control panel with a one-time link, so no password is shared with your browser. Every
              panel opening is logged against your name.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ support */

export function ClientSupportForm() {
  const { can } = useClientAuth();
  const { data: sites } = useSites();
  const [sent, setSent] = useState<string | null>(null);
  const form = useForm<ClientSupportRequestInput>({
    resolver: zodResolver(clientSupportRequestSchema),
    defaultValues: { siteId: null, subject: '', message: '' },
  });

  const submit = useMutation({
    mutationFn: (values: ClientSupportRequestInput) => clientApi<{ message: string }>('/support-requests', { method: 'POST', body: values }),
    onSuccess: (r) => {
      setSent(r.message);
      form.reset();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not send your request.'),
  });

  if (!can(CLIENT_CAPABILITIES.SUPPORT_REQUEST)) {
    return (
      <Alert variant="info">
        Your access level cannot raise requests from the portal. Please email the ASVA team directly, or ask the account owner to send the request.
      </Alert>
    );
  }

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <LifeBuoy className="size-5 text-brand" aria-hidden />
          Get help
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">Send a question or change request to the ASVA Innovation Lab team. We reply by email.</p>
      </div>

      {sent && <Alert variant="success">{sent}</Alert>}

      <Card>
        <CardContent className="p-5">
          <form className="space-y-4" onSubmit={form.handleSubmit((v) => submit.mutate(v))} noValidate>
            <Field id="support-site" label="Which website?" hint="Leave as “Not specific” for account or billing questions.">
              <NativeSelect {...form.register('siteId')}>
                <option value="">Not specific</option>
                {(sites ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.primaryDomain})
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="support-subject" label="Subject" required error={form.formState.errors.subject?.message}>
              <Input maxLength={150} {...form.register('subject')} />
            </Field>
            <Field id="support-message" label="How can we help?" required error={form.formState.errors.message?.message}>
              <Textarea rows={6} maxLength={5000} {...form.register('message')} />
            </Field>
            <Button type="submit" loading={submit.isPending}>
              Send request
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ profile */

export function ClientProfile() {
  const { user } = useClientAuth();

  const profileForm = useForm<UpdateProfileInput>({ resolver: zodResolver(updateProfileSchema), defaultValues: { name: user.name } });
  const passwordForm = useForm<ChangePasswordInput>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });

  const saveProfile = useMutation({
    mutationFn: (values: UpdateProfileInput) => clientApi('/auth/profile', { method: 'POST', body: values }),
    onSuccess: () => toast.success('Your details have been saved.'),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save your details.'),
  });

  const changePassword = useMutation({
    mutationFn: (values: ChangePasswordInput) => clientApi<{ message: string }>('/auth/change-password', { method: 'POST', body: values }),
    onSuccess: () => {
      toast.success('Password changed. Your other devices have been signed out.');
      passwordForm.reset();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not change your password.'),
  });

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold">My account</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {user.email} · {user.account.name}
          {user.lastLoginAt && ` · last signed in ${new Date(user.lastLoginAt).toLocaleString()}`}
        </p>
      </div>

      <Card>
        <CardContent className="p-5">
          <h2 className="font-semibold">Your details</h2>
          <form className="mt-4 space-y-4" onSubmit={profileForm.handleSubmit((v) => saveProfile.mutate(v))} noValidate>
            <Field id="profile-name" label="Full name" required error={profileForm.formState.errors.name?.message}>
              <Input {...profileForm.register('name')} />
            </Field>
            <Field id="profile-email" label="Email" hint="Ask ASVA to change the email address on your account.">
              <Input value={user.email} disabled readOnly />
            </Field>
            <Button type="submit" loading={saveProfile.isPending}>
              Save changes
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-5">
          <h2 className="font-semibold">Change password</h2>
          <p className="mt-1 text-sm text-muted-foreground">Changing your password signs you out everywhere else.</p>
          <form className="mt-4 space-y-4" onSubmit={passwordForm.handleSubmit((v) => changePassword.mutate(v))} noValidate>
            <Field id="current-password" label="Current password" required error={passwordForm.formState.errors.currentPassword?.message}>
              <Input type="password" autoComplete="current-password" {...passwordForm.register('currentPassword')} />
            </Field>
            <Field id="new-password" label="New password" required error={passwordForm.formState.errors.newPassword?.message}>
              <Input type="password" autoComplete="new-password" {...passwordForm.register('newPassword')} />
            </Field>
            <Field id="confirm-new-password" label="Confirm new password" required error={passwordForm.formState.errors.confirmPassword?.message}>
              <Input type="password" autoComplete="new-password" {...passwordForm.register('confirmPassword')} />
            </Field>
            <Button type="submit" loading={changePassword.isPending}>
              Change password
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
