'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import {
  checkPasswordStrength,
  clientLoginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  type ClientLoginInput,
  type ForgotPasswordInput,
  type ResetPasswordInput,
} from '@asva/shared';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form-controls';
import { Alert } from '@/components/ui/primitives';
import { ApiError, clientApi } from '@/lib/api/client-portal';

/** Only same-site portal paths are accepted after sign-in, so `next` cannot be an open redirect. */
function safeNext(next: string | null): string {
  return next && next.startsWith('/client') && !next.startsWith('//') ? next : '/client';
}

export function ClientLoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<ClientLoginInput>({ resolver: zodResolver(clientLoginSchema), defaultValues: { email: '', password: '' } });
  const { register, handleSubmit, formState } = form;

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    try {
      const user = await clientApi('/auth/login', { method: 'POST', body: values, noRefresh: true });
      queryClient.setQueryData(['client-me'], user);
      router.replace(safeNext(params.get('next')));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Unable to reach the server. Please try again.');
    }
  });

  return (
    <>
      <h1 className="text-center text-xl font-semibold">Client sign in</h1>
      <p className="mt-1 text-center text-sm text-muted-foreground">Access the websites ASVA Innovation Lab manages for you.</p>
      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
        <Field id="client-email" label="Email" error={formState.errors.email?.message}>
          <Input type="email" autoComplete="username" autoFocus {...register('email')} />
        </Field>
        <Field id="client-password" label="Password" error={formState.errors.password?.message}>
          <Input type="password" autoComplete="current-password" {...register('password')} />
        </Field>
        {error && <Alert variant="error">{error}</Alert>}
        <Button type="submit" className="w-full" size="lg" loading={formState.isSubmitting}>
          Sign in
        </Button>
        <p className="text-center text-sm">
          <Link href="/client/forgot-password" className="text-primary hover:underline">
            Forgot your password?
          </Link>
        </p>
      </form>
    </>
  );
}

export function ClientForgotPasswordForm() {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<ForgotPasswordInput>({ resolver: zodResolver(forgotPasswordSchema), defaultValues: { email: '' } });

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const r = await clientApi<{ message: string }>('/auth/forgot-password', { method: 'POST', body: values, noRefresh: true });
      setMessage(r.message);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Unable to reach the server.');
    }
  });

  return (
    <>
      <h1 className="text-center text-xl font-semibold">Reset your password</h1>
      <p className="mt-1 text-center text-sm text-muted-foreground">We will email you a single-use link that expires in 30 minutes.</p>
      {message ? (
        <Alert variant="success" className="mt-6">
          {message}
        </Alert>
      ) : (
        <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
          <Field id="client-fp-email" label="Email" error={form.formState.errors.email?.message}>
            <Input type="email" autoComplete="email" autoFocus {...form.register('email')} />
          </Field>
          {error && <Alert variant="error">{error}</Alert>}
          <Button type="submit" className="w-full" size="lg" loading={form.formState.isSubmitting}>
            Email me a reset link
          </Button>
        </form>
      )}
      <p className="mt-6 text-center text-sm">
        <Link href="/client/login" className="text-primary hover:underline">
          Back to sign in
        </Link>
      </p>
    </>
  );
}

function PasswordRules({ password }: { password: string }) {
  const problems = checkPasswordStrength(password);
  const rules = [
    { label: 'At least 12 characters', ok: password.length >= 12 },
    { label: 'An uppercase and a lowercase letter', ok: /[a-z]/.test(password) && /[A-Z]/.test(password) },
    { label: 'A number', ok: /\d/.test(password) },
  ];
  return (
    <ul className="space-y-1 text-xs" aria-live="polite">
      {rules.map((r) => (
        <li key={r.label} className={r.ok ? 'flex items-center gap-1.5 text-emerald-700' : 'flex items-center gap-1.5 text-muted-foreground'}>
          {r.ok ? <Check className="size-3.5" aria-hidden /> : <X className="size-3.5" aria-hidden />}
          {r.label}
        </li>
      ))}
      {password.length > 0 && problems.length > 0 && !rules.some((r) => !r.ok) && <li className="text-amber-700">{problems[0]}</li>}
    </ul>
  );
}

/** Shared by the reset-password and accept-invitation pages, which differ only in wording. */
export function ClientSetPasswordForm({ mode }: { mode: 'reset' | 'invite' }) {
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<ResetPasswordInput>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { token, password: '', confirmPassword: '' },
  });
  const password = form.watch('password');

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const path = mode === 'invite' ? '/auth/accept-invite' : '/auth/reset-password';
      const r = await clientApi<{ message: string }>(path, { method: 'POST', body: values, noRefresh: true });
      setMessage(r.message);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Unable to reach the server.');
    }
  });

  if (!token) {
    return (
      <>
        <h1 className="text-center text-xl font-semibold">This link is incomplete</h1>
        <Alert variant="error" className="mt-6">
          The link you followed is missing its token. Please open the most recent email we sent you, or request a new link.
        </Alert>
        <p className="mt-6 text-center text-sm">
          <Link href="/client/forgot-password" className="text-primary hover:underline">
            Request a new link
          </Link>
        </p>
      </>
    );
  }

  return (
    <>
      <h1 className="text-center text-xl font-semibold">{mode === 'invite' ? 'Set your password' : 'Choose a new password'}</h1>
      <p className="mt-1 text-center text-sm text-muted-foreground">
        {mode === 'invite' ? 'One step to activate your client portal account.' : 'You will be signed out of your other devices.'}
      </p>
      {message ? (
        <>
          <Alert variant="success" className="mt-6">
            {message}
          </Alert>
          <Button asChild className="mt-4 w-full" size="lg">
            <Link href="/client/login">Go to sign in</Link>
          </Button>
        </>
      ) : (
        <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
          <input type="hidden" {...form.register('token')} />
          <Field id="client-new-password" label="New password" error={form.formState.errors.password?.message}>
            <Input type="password" autoComplete="new-password" autoFocus {...form.register('password')} />
          </Field>
          <PasswordRules password={password} />
          <Field id="client-confirm-password" label="Confirm password" error={form.formState.errors.confirmPassword?.message}>
            <Input type="password" autoComplete="new-password" {...form.register('confirmPassword')} />
          </Field>
          {error && <Alert variant="error">{error}</Alert>}
          <Button type="submit" className="w-full" size="lg" loading={form.formState.isSubmitting}>
            {mode === 'invite' ? 'Activate my account' : 'Update password'}
          </Button>
        </form>
      )}
    </>
  );
}
