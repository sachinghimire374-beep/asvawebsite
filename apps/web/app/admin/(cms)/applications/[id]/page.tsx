'use client';

/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CalendarClock, Download, FileText, MailCheck, RefreshCw, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useState } from 'react';
import { toast } from 'sonner';
import {
  DEFAULT_INTERVIEW_TIMEZONE,
  formatFileSize,
  formatZonedDateTime,
  INTERVIEW_MODES,
  LABELS,
  PERMISSIONS,
  type ApplicationStatus,
  type InterviewMode,
} from '@asva/shared';
import { RequirePermission, useAuth } from '@/components/admin/auth';
import { StatusBadge } from '@/components/admin/ui';
import { Button } from '@/components/ui/button';
import { Checkbox, Field, Input, Label, NativeSelect, Textarea } from '@/components/ui/form-controls';
import { ConfirmDialog } from '@/components/ui/overlays';
import { Alert, Card, Skeleton } from '@/components/ui/primitives';
import { api, ApiError, downloadFile } from '@/lib/api/client';
import { formatDateTime } from '@/lib/utils';

/** Review form; remounted (via key) whenever the saved application changes. */
function ReviewCard({ app, canEdit, onSaved }: { app: any; canEdit: boolean; onSaved: (updated: any) => void }) {
  const [status, setStatus] = useState<string>(app.status);
  const [notify, setNotify] = useState(false);
  const [notes, setNotes] = useState<string>(app.internalNotes ?? '');
  const notifiable = app.notifiableStatuses.includes(status) && status !== app.status;
  const update = useMutation({
    mutationFn: (body: any) => api<any>(`/admin/applications/${app.id}`, { method: 'PATCH', body }),
    onSuccess: (d, vars) => {
      toast.success(vars.status && vars.notifyApplicant ? 'Status updated — the applicant will be emailed (if email is configured).' : 'Application updated');
      onSaved(d);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Update failed'),
  });
  // One-click decisions, offered only when the workflow actually allows them from here. Both
  // email the candidate: a decision the applicant is never told about is not a decision.
  const decide = (status: 'SELECTED' | 'REJECTED') =>
    update
      .mutateAsync({ status, notifyApplicant: true, ...(notes !== (app.internalNotes ?? '') ? { internalNotes: notes } : {}) })
      // The mutation's onError already reports the failure; swallow it so the dialog closes cleanly.
      .catch(() => undefined);
  const canAccept = app.allowedTransitions.includes('SELECTED');
  const canReject = app.allowedTransitions.includes('REJECTED');

  return (
    <Card className="space-y-4 p-5">
      <h2 className="font-semibold">Review</h2>
      {canEdit && (canAccept || canReject) && (
        <div className="space-y-2 rounded-lg border bg-muted/40 p-3">
          <p className="text-xs font-medium text-muted-foreground">Decision — the applicant is emailed automatically.</p>
          <div className="flex gap-2">
            {canAccept && (
              <ConfirmDialog
                destructive={false}
                title="Accept this applicant?"
                description={`${app.fullName} will be marked Selected and emailed that you are moving forward with their application.`}
                confirmLabel="Accept and email"
                onConfirm={() => decide('SELECTED')}
                trigger={
                  <Button className="flex-1" variant="outline">
                    <ThumbsUp /> Accept
                  </Button>
                }
              />
            )}
            {canReject && (
              <ConfirmDialog
                title="Reject this applicant?"
                description={`${app.fullName} will be marked Rejected and sent a courteous rejection email. This cannot be unsent.`}
                confirmLabel="Reject and email"
                onConfirm={() => decide('REJECTED')}
                trigger={
                  <Button className="flex-1" variant="outline">
                    <ThumbsDown /> Reject
                  </Button>
                }
              />
            )}
          </div>
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="app-status">Status</Label>
        <NativeSelect id="app-status" value={status} disabled={!canEdit} onChange={(e) => setStatus(e.target.value)}>
          <option value={app.status}>{LABELS.applicationStatus[app.status as ApplicationStatus]} (current)</option>
          {app.allowedTransitions.map((s: ApplicationStatus) => (
            <option key={s} value={s}>
              {LABELS.applicationStatus[s]}
            </option>
          ))}
        </NativeSelect>
      </div>
      {notifiable && (
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={notify} onCheckedChange={(v) => setNotify(v === true)} className="mt-0.5" />
          <span>Email the applicant about this status change</span>
        </label>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="app-notes">Internal notes</Label>
        <Textarea id="app-notes" rows={5} value={notes} disabled={!canEdit} onChange={(e) => setNotes(e.target.value)} />
      </div>
      {canEdit && (
        <Button
          className="w-full"
          loading={update.isPending}
          disabled={status === app.status && notes === (app.internalNotes ?? '')}
          onClick={() => update.mutate({ ...(status !== app.status ? { status, notifyApplicant: notify } : {}), internalNotes: notes })}
        >
          Save changes
        </Button>
      )}
    </Card>
  );
}

/** Interview scheduling / rescheduling. Mirrors the server rule: link for online, location for on-site. */
function InterviewCard({ app, onSaved }: { app: any; onSaved: (updated: any) => void }) {
  const current = app.interview;
  const [date, setDate] = useState<string>(current?.date ?? '');
  const [time, setTime] = useState<string>(current?.time ?? '10:00');
  const [timezone] = useState<string>(current?.timezone ?? app.defaultInterviewTimezone ?? DEFAULT_INTERVIEW_TIMEZONE);
  const [mode, setMode] = useState<InterviewMode>(current?.mode ?? 'ONLINE');
  const [meetingLink, setMeetingLink] = useState<string>(current?.meetingLink ?? '');
  const [location, setLocation] = useState<string>(current?.location ?? '');
  const [instructions, setInstructions] = useState<string>(current?.instructions ?? '');
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const save = useMutation({
    mutationFn: (body: any) => api<any>(`/admin/applications/${app.id}/interview`, { method: 'PUT', body }),
    onSuccess: (d) => {
      setErrors({});
      setReason('');
      toast.success(current ? 'Interview rescheduled — an updated invitation was queued.' : 'Interview scheduled — the invitation was queued.');
      onSaved(d);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.details?.length) {
        setErrors(Object.fromEntries(e.details.map((d: any) => [String(d.path), d.message])));
      }
      toast.error(e instanceof ApiError ? e.message : 'Could not save the interview');
    },
  });

  if (!current && !app.canScheduleInterview) {
    return (
      <Card className="space-y-2 p-5">
        <h2 className="flex items-center gap-2 font-semibold"><CalendarClock className="size-4" /> Interview</h2>
        <p className="text-sm text-muted-foreground">Shortlist this candidate first to schedule an interview.</p>
      </Card>
    );
  }

  return (
    <Card className="space-y-4 p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <CalendarClock className="size-4" /> {current ? 'Reschedule interview' : 'Schedule interview'}
      </h2>
      {current && (
        <div className="rounded-lg bg-muted/50 p-3 text-sm">
          <p className="font-medium">{formatZonedDateTime(current.scheduledAt, current.timezone)}</p>
          <p className="text-xs text-muted-foreground">
            {LABELS.interviewMode[current.mode as InterviewMode]} · {current.mode === 'ONLINE' ? current.meetingLink : current.location} · v{current.version}
            {current.scheduledBy ? ` · set by ${current.scheduledBy.name}` : ''}
          </p>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="iv-date" label="Date" required error={errors.date}>
          <Input id="iv-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field id="iv-time" label="Time" required error={errors.time} hint={timezone}>
          <Input id="iv-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
      </div>
      <Field id="iv-mode" label="Mode" required error={errors.mode}>
        <NativeSelect id="iv-mode" value={mode} onChange={(e) => setMode(e.target.value as InterviewMode)}>
          {INTERVIEW_MODES.map((m) => (
            <option key={m} value={m}>{LABELS.interviewMode[m]}</option>
          ))}
        </NativeSelect>
      </Field>
      {mode === 'ONLINE' ? (
        <Field id="iv-link" label="Meeting link" required error={errors.meetingLink}>
          <Input id="iv-link" type="url" placeholder="https://meet.google.com/..." value={meetingLink} onChange={(e) => setMeetingLink(e.target.value)} />
        </Field>
      ) : (
        <Field id="iv-location" label="Location" required error={errors.location}>
          <Input id="iv-location" placeholder="ASVA Innovation Lab, Kathmandu" value={location} onChange={(e) => setLocation(e.target.value)} />
        </Field>
      )}
      <Field id="iv-instructions" label="Additional instructions" error={errors.instructions} hint="Optional — included in the invitation email.">
        <Textarea id="iv-instructions" rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
      </Field>
      {current && (
        <Field id="iv-reason" label="Reason for rescheduling" hint="Optional — shown to the candidate.">
          <Input id="iv-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      )}
      <label className="flex items-start gap-2 text-sm">
        <Checkbox checked={notify} onCheckedChange={(v) => setNotify(v === true)} className="mt-0.5" />
        <span>Email the {current ? 'updated ' : ''}interview invitation to the candidate</span>
      </label>
      <Button
        className="w-full"
        loading={save.isPending}
        disabled={!date || !time}
        onClick={() =>
          save.mutate({
            date,
            time,
            timezone,
            mode,
            meetingLink: mode === 'ONLINE' ? meetingLink : undefined,
            location: mode === 'ONSITE' ? location : undefined,
            instructions: instructions || undefined,
            rescheduleReason: current && reason ? reason : undefined,
            notifyApplicant: notify,
          })
        }
      >
        {current ? 'Save new schedule' : 'Schedule and invite'}
      </Button>
      {current?.revisions?.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Previous schedules ({current.revisions.length})</summary>
          <ul className="mt-2 space-y-1.5">
            {current.revisions.map((r: any) => (
              <li key={r.id}>
                v{r.version}: {formatZonedDateTime(r.scheduledAt, r.timezone)} · {LABELS.interviewMode[r.mode as InterviewMode]}
                {r.rescheduleReason ? ` — ${r.rescheduleReason}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

/** Delivery status of every candidate-facing email, with a retry for the ones that failed. */
function NotificationsCard({ app, canRetry, onChanged }: { app: any; canRetry: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const retry = useMutation({
    mutationFn: (id: string) => api(`/admin/email-messages/${id}/retry`, { method: 'POST' }),
    onMutate: (id: string) => setBusy(id),
    onSettled: () => setBusy(null),
    onSuccess: () => {
      toast.success('Email re-queued for delivery');
      onChanged();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Retry failed'),
  });
  const emails: any[] = app.emails ?? [];
  return (
    <Card className="space-y-3 p-5">
      <h2 className="flex items-center gap-2 font-semibold"><MailCheck className="size-4" /> Email notifications</h2>
      {emails.length === 0 ? (
        <p className="text-sm text-muted-foreground">No emails have been queued for this applicant yet.</p>
      ) : (
        <ul className="divide-y text-sm">
          {emails.map((m) => (
            <li key={m.id} className="flex items-start justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate font-medium">{m.subject}</p>
                <p className="text-xs text-muted-foreground">
                  {m.category} · {m.status === 'SENT' && m.sentAt ? `sent ${formatDateTime(m.sentAt)}` : `queued ${formatDateTime(m.createdAt)}`}
                  {m.attempts > 0 ? ` · ${m.attempts} attempt${m.attempts === 1 ? '' : 's'}` : ''}
                  {m.provider ? ` · via ${m.provider}` : ''}
                </p>
                {m.providerMessageId && <p className="truncate text-xs text-muted-foreground/80">id {m.providerMessageId}</p>}
                {m.lastError && <p className="mt-0.5 text-xs text-destructive">{m.lastError}</p>}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <StatusBadge status={m.status} label={LABELS.emailStatus[m.status as keyof typeof LABELS.emailStatus]} />
                {canRetry && m.status !== 'SENT' && m.status !== 'PENDING' && (
                  <Button variant="outline" size="sm" loading={busy === m.id} onClick={() => retry.mutate(m.id)}>
                    <RefreshCw /> Retry
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function ApplicationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const qc = useQueryClient();
  const { can } = useAuth();
  const key = ['/admin/applications', id];
  const { data: app, isLoading, error } = useQuery({ queryKey: key, queryFn: () => api<any>(`/admin/applications/${id}`) });
  const remove = useMutation({
    mutationFn: () => api(`/admin/applications/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Application deleted');
      router.replace('/admin/applications');
    },
  });

  if (isLoading) return <Skeleton className="h-96" />;
  if (error || !app) return <Alert variant="error">{error instanceof ApiError ? error.message : 'Not found'}</Alert>;

  return (
    <RequirePermission permission={PERMISSIONS.APPLICATIONS_READ}>
      <Link href="/admin/applications" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> All applications
      </Link>
      <div className="mb-6 mt-1 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold">{app.fullName}</h1>
          <p className="text-sm text-muted-foreground">
            {app.job?.title ?? 'General application'} · applied {formatDateTime(app.createdAt)}
          </p>
        </div>
        <StatusBadge status={app.status} />
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6">
          <Card className="p-5 text-sm">
            <dl className="grid gap-4 sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Email</dt><dd><a className="text-primary hover:underline" href={`mailto:${app.email}`}>{app.email}</a></dd></div>
              <div><dt className="text-muted-foreground">Phone</dt><dd>{app.phone}</dd></div>
              {app.linkedinUrl && <div><dt className="text-muted-foreground">LinkedIn</dt><dd><a className="text-primary hover:underline" href={app.linkedinUrl} target="_blank" rel="noopener noreferrer">{app.linkedinUrl}</a></dd></div>}
              {app.portfolioUrl && <div><dt className="text-muted-foreground">Portfolio</dt><dd><a className="text-primary hover:underline" href={app.portfolioUrl} target="_blank" rel="noopener noreferrer">{app.portfolioUrl}</a></dd></div>}
              <div><dt className="text-muted-foreground">Consent recorded</dt><dd>{formatDateTime(app.consentAt)}</dd></div>
            </dl>
          </Card>
          {app.resume && (
            <Card className="flex items-center justify-between gap-3 p-5">
              <span className="flex min-w-0 items-center gap-3 text-sm">
                <FileText className="size-8 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{app.resume.originalName}</span>
                  <span className="text-xs text-muted-foreground">{formatFileSize(app.resume.size)}</span>
                </span>
              </span>
              {can(PERMISSIONS.APPLICATIONS_RESUME) ? (
                <Button variant="outline" onClick={() => downloadFile(`/admin/applications/${id}/resume`, undefined, app.resume.originalName).catch(() => toast.error('Download failed'))}>
                  <Download /> Download CV
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">No permission to download</span>
              )}
            </Card>
          )}
          <Card className="p-5">
            <h2 className="font-semibold">Cover letter</h2>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed">{app.coverLetter || <span className="text-muted-foreground">No cover letter provided.</span>}</p>
          </Card>
        </div>
        <div className="space-y-6">
          <ReviewCard
            key={app.updatedAt}
            app={app}
            canEdit={can(PERMISSIONS.APPLICATIONS_UPDATE)}
            onSaved={(d) => {
              qc.setQueryData(key, d);
              void qc.invalidateQueries({ queryKey: ['/admin/applications'], exact: false });
            }}
          />
          {can(PERMISSIONS.APPLICATIONS_INTERVIEW) && (
            <InterviewCard
              key={`interview-${app.updatedAt}-${app.interview?.updatedAt ?? 'none'}`}
              app={app}
              onSaved={(d) => {
                qc.setQueryData(key, d);
                void qc.invalidateQueries({ queryKey: ['/admin/applications'], exact: false });
              }}
            />
          )}
          {can(PERMISSIONS.EMAIL_READ) && (
            <NotificationsCard app={app} canRetry={can(PERMISSIONS.EMAIL_RETRY)} onChanged={() => void qc.invalidateQueries({ queryKey: key })} />
          )}
          {can(PERMISSIONS.APPLICATIONS_DELETE) && (
            <Card className="border-red-200 p-5">
              <h2 className="font-semibold text-destructive">Delete application</h2>
              <p className="mt-1 text-xs text-muted-foreground">Removes the application and the stored resume permanently.</p>
              <ConfirmDialog title="Delete this application?" description="The candidate’s data and CV will be permanently deleted." confirmLabel="Delete" onConfirm={() => remove.mutateAsync()} trigger={<Button variant="outline" className="mt-3 w-full text-destructive"><Trash2 /> Delete</Button>} />
            </Card>
          )}
        </div>
      </div>
    </RequirePermission>
  );
}
