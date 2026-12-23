'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

const INCIDENT_TYPES = [
  { id: 'harassment', label: 'Harassment',   emoji: '⚠️' },
  { id: 'stalking',   label: 'Stalking',     emoji: '👁️' },
  { id: 'assault',    label: 'Assault',      emoji: '🚨' },
  { id: 'theft',      label: 'Theft',        emoji: '💼' },
  { id: 'other',      label: 'Other',        emoji: '📋' },
];

const SEVERITY_LABELS: Record<number, string> = {
  1: 'Minor',
  2: 'Low',
  3: 'Moderate',
  4: 'Serious',
  5: 'Critical',
};

export default function ReportPage() {
  const router           = useRouter();
  const [type,      setType]      = useState('');
  const [severity,  setSeverity]  = useState(3);
  const [location,  setLocation]  = useState('');
  const [desc,      setDesc]      = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [loading,   setLoading]   = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!type || !location) return;
    setLoading(true);
    // Simulate submit — wire to POST /api/v1/reports when backend is ready
    await new Promise((r) => setTimeout(r, 1200));
    setLoading(false);
    setSubmitted(true);
  };

  if (submitted) {
    return (
      <div className="pointer-events-auto absolute inset-0 bg-[#0E1117]/95
        flex flex-col items-center justify-center gap-6 p-6">
        <div className="w-20 h-20 rounded-full bg-teal-500/10 border border-teal-500/20
          flex items-center justify-center">
          <svg viewBox="0 0 24 24" fill="none" stroke="#7ECBA1"
            strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
            className="w-9 h-9" aria-hidden="true">
            <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
            <polyline points="22 4 12 14.01 9 11.01"/>
          </svg>
        </div>
        <div className="text-center">
          <h2 className="text-xl font-bold text-white mb-2">Report submitted</h2>
          <p className="text-sm text-gray-500 leading-relaxed max-w-xs">
            Thank you. Your report helps keep Pune safer.
            It will be reviewed and update the safety score within 5 minutes.
          </p>
        </div>
        <button
          onClick={() => router.push('/dashboard')}
          className="px-6 py-3 rounded-2xl bg-violet-600 hover:bg-violet-500
            text-white text-sm font-medium transition-colors
            focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
        >
          Back to map
        </button>
      </div>
    );
  }

  return (
    <div className="pointer-events-auto absolute inset-0 bg-[#0E1117]
      overflow-y-auto flex flex-col"
      style={{ paddingBottom: 'calc(env(safe-area-inset-bottom,0px) + 80px)' }}>

      {/* Header */}
      <div className="flex items-center gap-3 p-4 border-b border-white/[0.06]">
        <button
          onClick={() => router.back()}
          aria-label="Go back"
          className="w-9 h-9 rounded-xl bg-white/[0.05] border border-white/10
            flex items-center justify-center text-gray-400
            hover:text-white transition-colors
            focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-4 h-4" aria-hidden="true">
            <polyline points="15 18 9 12 15 6"/>
          </svg>
        </button>
        <div>
          <h1 className="text-base font-semibold text-white">Report an incident</h1>
          <p className="text-xs text-gray-500">Anonymous reporting available</p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col gap-6 p-4">

        {/* Incident type */}
        <div>
          <label className="block text-xs font-medium text-gray-500
            uppercase tracking-widest mb-3">
            Type of incident <span className="text-red-500">*</span>
          </label>
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="Incident type">
            {INCIDENT_TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setType(t.id)}
                aria-pressed={type === t.id}
                className={`flex flex-col items-center gap-1.5 p-3 rounded-2xl
                  border text-xs font-medium transition-all
                  focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500
                  ${type === t.id
                    ? 'bg-violet-600/15 border-violet-500/50 text-violet-300'
                    : 'bg-white/[0.03] border-white/10 text-gray-500 hover:border-white/20'}`}
              >
                <span className="text-xl" aria-hidden="true">{t.emoji}</span>
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Location */}
        <div>
          <label htmlFor="location" className="block text-xs font-medium
            text-gray-500 uppercase tracking-widest mb-2">
            Location <span className="text-red-500">*</span>
          </label>
          <input
            id="location"
            type="text"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="e.g. FC Road near Café Coffee Day"
            required
            className="w-full h-11 rounded-xl bg-[#161B25] border border-white/10
              px-4 text-sm text-gray-100 placeholder:text-gray-600 outline-none
              focus:border-violet-500/60 focus:ring-1 focus:ring-violet-500/30
              transition-all"
          />
        </div>

        {/* Severity */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <label className="text-xs font-medium text-gray-500 uppercase tracking-widest">
              Severity
            </label>
            <span className="text-xs font-medium text-violet-400">
              {severity} — {SEVERITY_LABELS[severity]}
            </span>
          </div>
          <input
            type="range"
            min={1} max={5} step={1}
            value={severity}
            onChange={(e) => setSeverity(Number(e.target.value))}
            aria-label={`Severity level ${severity} of 5: ${SEVERITY_LABELS[severity]}`}
            className="w-full accent-violet-500"
          />
          <div className="flex justify-between mt-1">
            {[1,2,3,4,5].map((n) => (
              <span key={n} className="text-[10px] text-gray-700">{n}</span>
            ))}
          </div>
        </div>

        {/* Description */}
        <div>
          <label htmlFor="description" className="block text-xs font-medium
            text-gray-500 uppercase tracking-widest mb-2">
            Description
          </label>
          <textarea
            id="description"
            rows={4}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="Describe what happened (optional but helpful)…"
            maxLength={2000}
            className="w-full rounded-xl bg-[#161B25] border border-white/10
              px-4 py-3 text-sm text-gray-100 placeholder:text-gray-600 outline-none
              focus:border-violet-500/60 focus:ring-1 focus:ring-violet-500/30
              transition-all resize-none"
          />
          <p className="text-[10px] text-gray-700 text-right mt-1">
            {desc.length} / 2000
          </p>
        </div>

        {/* Anonymous toggle */}
        <label className="flex items-center justify-between cursor-pointer
          p-4 rounded-2xl bg-white/[0.03] border border-white/[0.06]">
          <div>
            <p className="text-sm font-medium text-gray-300">Submit anonymously</p>
            <p className="text-xs text-gray-600 mt-0.5">
              Your name and account will not be linked to this report
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={anonymous}
            onClick={() => setAnonymous((a) => !a)}
            className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0
              focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500
              ${anonymous ? 'bg-violet-600' : 'bg-white/10'}`}
          >
            <span
              className={`absolute top-1 w-4 h-4 rounded-full bg-white
                transition-transform duration-200
                ${anonymous ? 'translate-x-6' : 'translate-x-1'}`}
              aria-hidden="true"
            />
          </button>
        </label>

        {/* Submit */}
        <button
          type="submit"
          disabled={!type || !location || loading}
          className={`w-full h-12 rounded-2xl font-semibold text-sm
            flex items-center justify-center gap-2 transition-all
            focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500
            ${(!type || !location)
              ? 'bg-white/[0.05] border border-white/10 text-gray-600 cursor-not-allowed'
              : loading
              ? 'bg-violet-600/70 text-white/70 cursor-wait'
              : 'bg-violet-600 hover:bg-violet-500 text-white active:scale-[0.98]'}`}
        >
          {loading && (
            <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24"
              fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="10" stroke="currentColor"
                strokeWidth="3" strokeDasharray="31.4"
                strokeDashoffset="10" strokeLinecap="round"/>
            </svg>
          )}
          {loading ? 'Submitting…' : 'Submit report'}
        </button>

      </form>
    </div>
  );
}