'use client';

/**
 * SafePune — Profile
 * FILE: apps/web/app/(auth)/profile/page.tsx
 *
 *   - Name, phone (or email for an email-only account), role badge.
 *   - Edit name + preferred language → PATCH /users/me (auth store updated).
 *   - Email: add / change it with a code mailed to the new address
 *     (POST /auth/request-email-otp, then PATCH /users/me { email, email_otp }),
 *     or remove it when the account also has a phone.
 *   - Emergency contacts (#contacts, linked from /sos): list, add (name,
 *     phone, relationship), make primary, remove; max 5; inline validation
 *     plus the API's `fields` / 409 messages.
 *   - Log out through the auth store (POST /auth/logout, then /login).
 *   - Logged out → "Log in to manage your profile".
 */

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';

import { CONTACTS_QUERY_KEY, useContacts } from '@/hooks/useContacts';
import { useHideMapControls } from '@/hooks/useHideMapControls';
import { getApiErrorMessage, getCodeSendError, getApiFieldErrors, isApiError } from '@/lib/api-client';
import {
  addContact,
  CONTACT_PHONE_RE,
  deleteContact,
  normaliseIndianPhone,
  RELATIONSHIPS,
  requestEmailCode,
  setPrimaryContact,
  updateMe,
  type EmergencyContact,
  type Relationship,
} from '@/lib/users-api';
import { cssColor } from '@/lib/theme';
import BackButton from '@/components/ui/BackButton';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { useAuthStore, type PreferredLanguage, type UserRole } from '@/stores/auth-store';
import { useQueryClient } from '@tanstack/react-query';

const LANGUAGES: Array<{ id: PreferredLanguage; label: string }> = [
  { id: 'en', label: 'English' },
  { id: 'hi', label: 'हिन्दी (Hindi)' },
  { id: 'mr', label: 'मराठी (Marathi)' },
];

const ROLE_LABELS: Record<UserRole, string> = {
  user:        'Member',
  verifier:    'Community verifier',
  ngo_partner: 'NGO partner',
  city_admin:  'City admin',
  moderator:   'Moderator',
  super_admin: 'Super admin',
};

const fieldClass = `w-full h-11 rounded-xl bg-surface border border-line/10
  px-4 text-sm text-ink-100 placeholder:text-ink-600 outline-none
  focus:border-accent-500/60 focus:ring-1 focus:ring-accent-500/30 transition-all`;

const labelClass = 'block text-xs font-medium text-ink-500 uppercase tracking-widest mb-2';

function FieldError({ msg }: { msg?: string }) {
  return msg ? <p className="text-xs text-danger-400 mt-1.5" role="alert">{msg}</p> : null;
}

function Card({ children, id, title }: { children: React.ReactNode; id?: string; title: string }) {
  return (
    <section id={id} className="rounded-2xl bg-overlay/[0.03] border border-line/[0.06] p-4 scroll-mt-4" aria-labelledby={`${id ?? title}-h`}>
      <h2 id={`${id ?? title}-h`} className="text-sm font-semibold text-ink mb-3">{title}</h2>
      {children}
    </section>
  );
}

function formatPhone(p: string): string {
  const m = /^\+91(\d{5})(\d{5})$/.exec(p);
  return m ? `+91 ${m[1]} ${m[2]}` : p;
}

function AppearanceSection() {
  return (
    <div data-theme-ui>
      <Card title="Appearance">
        <ThemeToggle />
        <p className="text-xs text-ink-500 mt-3">System follows your device&rsquo;s light or dark setting. Saved on this device.</p>
      </Card>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Profile details
// ─────────────────────────────────────────────────────────────────────────────

function ProfileForm() {
  const user       = useAuthStore((s) => s.user);
  const updateUser = useAuthStore((s) => s.updateUser);

  const [name, setName] = useState(user?.fullName ?? '');
  const [lang, setLang] = useState<PreferredLanguage>(user?.preferredLanguage ?? 'en');
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  if (!user) return null;
  const dirty = name.trim() !== user.fullName || lang !== user.preferredLanguage;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmed = name.trim();
    if (trimmed.length < 2) { setFields({ full_name: 'Name must be at least 2 characters' }); return; }
    setFields({});
    setState('saving');
    try {
      const patch: { fullName?: string; preferredLanguage?: PreferredLanguage } = {};
      if (trimmed !== user.fullName) patch.fullName = trimmed;
      if (lang !== user.preferredLanguage) patch.preferredLanguage = lang;
      const { user: updated } = await updateMe(patch);
      updateUser(updated);
      setName(updated.fullName);
      setState('saved');
    } catch (err) {
      setFields(getApiFieldErrors(err));
      setError(getApiErrorMessage(err));
      setState('error');
    }
  };

  return (
    <form onSubmit={save} noValidate className="flex flex-col gap-4">
      <div>
        <label htmlFor="full-name" className={labelClass}>Name</label>
        <input id="full-name" value={name} maxLength={100} autoComplete="name"
          onChange={(e) => { setName(e.target.value); setState('idle'); }} className={fieldClass} />
        <FieldError msg={fields.full_name} />
      </div>
      <div>
        <label htmlFor="language" className={labelClass}>Preferred language</label>
        <select id="language" value={lang}
          onChange={(e) => { setLang(e.target.value as PreferredLanguage); setState('idle'); }}
          className={fieldClass}>
          {LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
        </select>
        <FieldError msg={fields.preferred_language} />
      </div>
      {state === 'error' && error && Object.keys(fields).length === 0 && (
        <p className="text-xs text-danger-400" role="alert">{error}</p>
      )}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={!dirty || state === 'saving'}
          className="h-10 px-5 rounded-xl bg-accent-600 hover:bg-accent-500 disabled:bg-overlay/[0.05]
            disabled:text-ink-600 dark:disabled:text-ink-700 text-on-accent text-sm font-medium transition-colors
            focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500">
          {state === 'saving' ? 'Saving…' : 'Save changes'}
        </button>
        {state === 'saved' && !dirty && (
          <span className="text-xs text-ok-400" role="status">✓ Saved</span>
        )}
      </div>
    </form>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Email (verified with a code; accounts are never merged)
// ─────────────────────────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function emailError(err: unknown): string {
  if (isApiError(err, 'INVALID_OTP'))       return 'Incorrect code. Check the email and try again.';
  if (isApiError(err, 'OTP_EXPIRED'))       return 'This code has expired. Send a new one.';
  if (isApiError(err, 'TOO_MANY_ATTEMPTS')) return 'Too many incorrect codes. Try again in 15 minutes.';
  if (isApiError(err, 'RATE_LIMITED'))      return 'Too many codes requested. Please wait an hour before trying again.';
  if (isApiError(err, 'EMAIL_IN_USE'))      return 'This address already belongs to another SafePune account.';
  return getCodeSendError(err) ?? getApiErrorMessage(err);
}

function EmailSection() {
  const user       = useAuthStore((s) => s.user);
  const updateUser = useAuthStore((s) => s.updateUser);
  const [step,  setStep]  = useState<'view' | 'address' | 'code'>('view');
  const [email, setEmail] = useState('');
  const [code,  setCode]  = useState('');
  const [busy,  setBusy]  = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note,  setNote]  = useState<string | null>(null);

  if (!user) return null;
  const current = user.email ?? null;

  const reset = () => { setStep('view'); setEmail(''); setCode(''); setError(null); };

  const sendCode = async (e?: FormEvent) => {
    e?.preventDefault();
    setError(null); setNote(null);
    const address = email.trim().toLowerCase();
    if (!EMAIL_RE.test(address)) { setError('Enter a valid email address'); return; }
    setBusy(true);
    try {
      await requestEmailCode(address);
      setEmail(address); setStep('code');
    } catch (err) {
      if (isApiError(err, 'OTP_COOLDOWN')) { setEmail(address); setStep('code'); setNote('A code was sent less than a minute ago; enter that one.'); }
      else setError(getApiFieldErrors(err).email ?? emailError(err));
    } finally { setBusy(false); }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\d{6}$/.test(code)) { setError('Enter the 6-digit code'); return; }
    setBusy(true);
    try {
      const { user: updated } = await updateMe({ email, emailOtp: code });
      updateUser(updated);
      reset(); setNote('✓ Email verified and saved');
    } catch (err) {
      setCode('');
      setError(emailError(err));
    } finally { setBusy(false); }
  };

  const remove = async () => {
    setError(null); setNote(null); setBusy(true);
    try {
      const { user: updated } = await updateMe({ email: null });
      updateUser(updated);
      setNote('Email removed');
    } catch (err) { setError(emailError(err)); }
    finally { setBusy(false); }
  };

  const smallBtn = `h-9 px-4 rounded-xl text-xs font-medium focus:outline-none
    focus-visible:ring-2 focus-visible:ring-accent-500 disabled:opacity-50`;

  return (
    <div className="flex flex-col gap-3" data-testid="email-section">
      {step === 'view' && (
        <div className="flex items-center gap-3">
          <p className="flex-1 min-w-0 text-sm text-ink-300 truncate" data-testid="profile-email">
            {current ?? <span className="text-ink-600">No email added</span>}
          </p>
          <button type="button" onClick={() => { setStep('address'); setNote(null); }}
            className={`${smallBtn} bg-overlay/[0.05] text-ink-200 hover:bg-overlay/[0.08]`}>
            {current ? 'Change' : 'Add email'}
          </button>
          {current && user.phone && (
            <button type="button" onClick={remove} disabled={busy}
              className={`${smallBtn} text-danger-300 border border-danger-500/30 hover:bg-danger-500/10`}>Remove</button>
          )}
        </div>
      )}
      {step === 'address' && (
        <form onSubmit={sendCode} noValidate className="flex flex-col gap-2">
          <label htmlFor="new-email" className="sr-only">Email address</label>
          <input id="new-email" type="email" inputMode="email" autoComplete="email" value={email}
            maxLength={254} placeholder="name@gmail.com" onChange={(e) => setEmail(e.target.value)} className={fieldClass} />
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={`${smallBtn} bg-accent-600 hover:bg-accent-500 text-on-accent`}>
              {busy ? 'Sending…' : 'Send code'}
            </button>
            <button type="button" onClick={reset} className={`${smallBtn} text-ink-400 hover:text-ink-200`}>Cancel</button>
          </div>
        </form>
      )}
      {step === 'code' && (
        <form onSubmit={verify} noValidate className="flex flex-col gap-2">
          <p className="text-xs text-ink-500">Enter the 6-digit code we sent to <span className="text-ink-300">{email}</span>.</p>
          <label htmlFor="email-code" className="sr-only">Verification code</label>
          <input id="email-code" value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
            placeholder="6-digit code" onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            className={`${fieldClass} font-mono tracking-[0.4em]`} />
          <div className="flex gap-2">
            <button type="submit" disabled={busy || code.length !== 6} className={`${smallBtn} bg-accent-600 hover:bg-accent-500 text-on-accent`}>
              {busy ? 'Verifying…' : 'Verify and save'}
            </button>
            <button type="button" onClick={() => { setCode(''); void sendCode(); }} disabled={busy}
              className={`${smallBtn} text-accent-300 hover:text-accent-200`}>Resend</button>
            <button type="button" onClick={reset} className={`${smallBtn} text-ink-400 hover:text-ink-200`}>Cancel</button>
          </div>
        </form>
      )}
      {error && <p className="text-xs text-danger-400" role="alert">{error}</p>}
      {note && !error && <p className="text-xs text-ok-400" role="status">{note}</p>}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Emergency contacts
// ─────────────────────────────────────────────────────────────────────────────

function AddContactForm({ onAdded, existing }: { onAdded: () => void; existing: EmergencyContact[] }) {
  const ownPhone = useAuthStore((s) => s.user?.phone);
  const [name,  setName]  = useState('');
  const [phone, setPhone] = useState('');
  const [rel,   setRel]   = useState<Relationship | ''>('');
  const [busy,  setBusy]  = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const validate = (): Record<string, string> => {
    const e: Record<string, string> = {};
    if (name.trim().length < 2) e.contact_name = 'Enter a name (at least 2 characters)';
    const p = normaliseIndianPhone(phone);
    if (!CONTACT_PHONE_RE.test(p)) e.contact_phone = 'Enter a 10-digit Indian mobile number starting with 6–9';
    else if (p === ownPhone) e.contact_phone = 'You cannot add your own number';
    else if (existing.some((c) => c.contactPhone === p)) e.contact_phone = 'This number is already in your contacts';
    return e;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const errs = validate();
    setFields(errs);
    if (Object.keys(errs).length > 0) return;
    setBusy(true);
    try {
      await addContact({ contactName: name.trim(), contactPhone: normaliseIndianPhone(phone), relationship: rel || null });
      setName(''); setPhone(''); setRel('');
      onAdded();
    } catch (err) {
      const f = getApiFieldErrors(err);
      setFields(f);
      if (Object.keys(f).length === 0) setError(getApiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3 mt-4 pt-4 border-t border-line/[0.06]"
      aria-label="Add an emergency contact">
      <p className="text-xs font-medium text-ink-400">Add a contact</p>
      <div>
        <label htmlFor="contact-name" className="sr-only">Contact name</label>
        <input id="contact-name" value={name} maxLength={100} placeholder="Name" autoComplete="off"
          onChange={(e) => setName(e.target.value)} className={fieldClass} aria-invalid={!!fields.contact_name} />
        <FieldError msg={fields.contact_name} />
      </div>
      <div>
        <label htmlFor="contact-phone" className="sr-only">Mobile number</label>
        <input id="contact-phone" value={phone} inputMode="tel" placeholder="Mobile, e.g. 98765 43210" autoComplete="off"
          onChange={(e) => setPhone(e.target.value)} onBlur={() => phone && setPhone(normaliseIndianPhone(phone))}
          className={fieldClass} aria-invalid={!!fields.contact_phone} />
        <FieldError msg={fields.contact_phone} />
      </div>
      <div>
        <label htmlFor="contact-rel" className="sr-only">Relationship</label>
        <select id="contact-rel" value={rel} onChange={(e) => setRel(e.target.value as Relationship | '')}
          className={`${fieldClass} capitalize`}>
          <option value="">Relationship (optional)</option>
          {RELATIONSHIPS.map((r) => <option key={r} value={r} className="capitalize">{r}</option>)}
        </select>
        <FieldError msg={fields.relationship} />
      </div>
      {error && <p className="text-xs text-danger-400" role="alert">{error}</p>}
      <button type="submit" disabled={busy}
        className="h-10 rounded-xl bg-accent-600 hover:bg-accent-500 disabled:opacity-60 text-on-accent text-sm font-medium
          focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500">
        {busy ? 'Adding…' : 'Add contact'}
      </button>
    </form>
  );
}

function ContactRow({ c, onChanged }: { c: EmergencyContact; onChanged: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); onChanged(); } catch (err) { setError(getApiErrorMessage(err)); setBusy(false); }
  };

  return (
    <li className="py-3 border-b border-line/[0.04] last:border-0" data-testid="contact-row">
      <div className="flex items-center gap-3">
        <div className="w-9 h-9 rounded-full bg-accent-600/15 text-accent-300 text-sm font-semibold
          flex items-center justify-center flex-shrink-0" aria-hidden="true">
          {c.contactName.charAt(0).toUpperCase()}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm text-ink-100 truncate">
            {c.contactName}
            {c.isPrimary && (
              <span className="ml-2 text-[10px] font-semibold text-ok-300 bg-ok-500/10 border border-ok-500/20
                rounded px-1.5 py-0.5 align-middle">PRIMARY</span>
            )}
          </p>
          <p className="text-xs text-ink-500">
            {formatPhone(c.contactPhone)}{c.relationship ? <span className="capitalize"> · {c.relationship}</span> : null}
          </p>
        </div>
        {!confirm ? (
          <div className="flex items-center gap-2">
            {!c.isPrimary && (
              <button type="button" disabled={busy} onClick={() => run(() => setPrimaryContact(c.id))}
                className="text-[11px] text-ink-400 hover:text-ink px-2 py-1 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500">
                Make primary
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => setConfirm(true)} aria-label={`Remove ${c.contactName}`}
              className="text-[11px] text-danger-400 hover:text-danger-300 px-2 py-1 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-500">
              Remove
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy} onClick={() => run(() => deleteContact(c.id))}
              className="text-[11px] font-semibold text-on-accent bg-danger-600 hover:bg-danger-500 px-2.5 py-1 rounded
                focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-400">
              {busy ? 'Removing…' : 'Confirm'}
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirm(false)}
              className="text-[11px] text-ink-400 px-2 py-1 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500">
              Cancel
            </button>
          </div>
        )}
      </div>
      {error && <p className="text-xs text-danger-400 mt-1.5 ml-12" role="alert">{error}</p>}
    </li>
  );
}

function ContactsSection() {
  const qc = useQueryClient();
  const { data, isLoading, isError, error, refetch } = useContacts();
  const refresh = () => { void qc.invalidateQueries({ queryKey: CONTACTS_QUERY_KEY }); };

  // /sos links to /profile#contacts: scroll there once the list has rendered.
  useEffect(() => {
    if (data && window.location.hash === '#contacts') {
      document.getElementById('contacts')?.scrollIntoView({ block: 'start' });
    }
  }, [data]);

  const contacts = data?.contacts ?? [];
  const max = data?.max ?? 5;

  return (
    <Card id="contacts" title={`Emergency contacts${data ? ` (${contacts.length}/${max})` : ''}`}>
      <p className="text-xs text-ink-500 leading-relaxed mb-3">
        When you trigger SOS, these people get an SMS with a map link to where your alert was sent. They
        don’t get later location updates. In this demo, SMS is simulated. You can add up to {max}.
      </p>

      {isLoading && <p className="text-xs text-ink-500 py-2">Loading contacts…</p>}
      {isError && (
        <div className="text-xs text-danger-400 py-2 flex items-center gap-3" role="alert">
          <span>Couldn’t load your contacts: {getApiErrorMessage(error)}</span>
          <button type="button" onClick={() => refetch()} className="text-accent-300 underline">Retry</button>
        </div>
      )}

      {data && contacts.length === 0 && (
        <p className="text-sm text-warn-300 bg-warn-500/10 border border-warn-500/20 rounded-xl px-3 py-2.5">
          No emergency contacts yet. Add at least one so SOS can alert someone.
        </p>
      )}

      {contacts.length > 0 && (
        <ul className="divide-y divide-line/[0.04]" aria-label="Your emergency contacts">
          {contacts.map((c) => <ContactRow key={c.id} c={c} onChanged={refresh} />)}
        </ul>
      )}

      {data && contacts.length < max && <AddContactForm onAdded={refresh} existing={contacts} />}
      {data && contacts.length >= max && (
        <p className="text-xs text-ink-500 mt-3">
          You have the maximum of {max} contacts. Remove one to add someone else.
        </p>
      )}
    </Card>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Page
// ─────────────────────────────────────────────────────────────────────────────

export default function ProfilePage() {
  const user            = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isLoading       = useAuthStore((s) => s.isLoading);
  const authChecked     = useAuthStore((s) => s.authChecked);
  const logout          = useAuthStore((s) => s.logout);
  const [loggingOut, setLoggingOut] = useState(false);
  useHideMapControls();

  const shell = 'pointer-events-auto absolute inset-0 bg-canvas overflow-y-auto md:px-24';

  if (!isAuthenticated || !user) {
    if (isLoading || !authChecked) {
      return <div className={`${shell} flex items-center justify-center text-sm text-ink-500`}>Loading your profile…</div>;
    }
    return (
      <div className={`${shell} flex flex-col items-center justify-center gap-5 p-6 text-center`}>
        <div className="absolute left-4 top-4"><BackButton /></div>
        <div className="w-16 h-16 rounded-full bg-accent-600/10 border border-accent-500/20 flex items-center justify-center">
          <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('accent-pale')} strokeWidth="2" className="w-7 h-7" aria-hidden="true">
            <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/>
          </svg>
        </div>
        <div>
          <h1 className="text-lg font-semibold text-ink mb-1">Log in to manage your profile</h1>
          <p className="text-sm text-ink-500 max-w-xs">Your name, language and the emergency contacts who get your SOS message.</p>
        </div>
        <Link href="/login?returnTo=%2Fprofile"
          className="px-6 py-3 rounded-2xl bg-accent-600 hover:bg-accent-500 text-on-accent text-sm font-medium
            focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500">
          Log in
        </Link>
      </div>
    );
  }

  return (
    <div className={shell} style={{ paddingBottom: 'calc(var(--nav-h) + var(--fab-room) + 32px)' }}>
      <header className="flex items-center gap-3 p-4 border-b border-line/[0.06]">
        <BackButton compact />
        <div className="w-12 h-12 rounded-full bg-accent-600/20 text-accent-200 text-lg font-semibold
          flex items-center justify-center" aria-hidden="true">
          {user.fullName.charAt(0).toUpperCase()}
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold text-ink truncate" data-testid="profile-name">{user.fullName}</h1>
          <p className="text-xs text-ink-500 truncate">{user.phone ? formatPhone(user.phone) : user.email}</p>
        </div>
        <span className="text-[10px] font-semibold uppercase tracking-wider text-accent-300 bg-accent-600/15
          border border-accent-500/30 rounded-full px-2.5 py-1">
          {ROLE_LABELS[user.role] ?? user.role}
        </span>
      </header>

      <div className="flex flex-col gap-4 p-4">
        <Card title="Your details"><ProfileForm /></Card>
        <Card title="Email"><EmailSection /></Card>
        <ContactsSection />
        <AppearanceSection />
        <button
          type="button"
          disabled={loggingOut}
          onClick={() => { setLoggingOut(true); void logout(); }}
          className="h-11 rounded-xl border border-danger-500/30 text-danger-300 hover:bg-danger-500/10 text-sm font-medium
            focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-500 disabled:opacity-60"
        >
          {loggingOut ? 'Logging out…' : 'Log out'}
        </button>
      </div>
    </div>
  );
}
