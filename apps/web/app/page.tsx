/**
 * SafePune — Home Page
 * =====================
 * File: app/page.jsx  (Next.js App Router)
 *
 * Design direction: Civic dark-mode precision command centre.
 * Deep navy canvas, electric violet accent, sharp grid lines
 * evoking city infrastructure maps. Authoritative yet approachable.
 *
 * Dependencies (install if not already present):
 *   npm install axios
 *
 * Usage: Copy this file to app/page.jsx in your Next.js project.
 * The component is self-contained and uses Tailwind CSS utility classes.
 */

"use client";

import { useState, useEffect, useRef, FormEvent } from "react";

import HeaderMenu from "@/components/nav/HeaderMenu";
import { useAuthStore, type AuthUser } from "@/stores/auth-store";

// ─── Design tokens (mirrors tailwind.config.js extensions) ───────────────────
const TOKEN = {
  violet:      "#7C5CFC",
  violetLight: "#A68DFE",
  violetDim:   "#3D2E80",
  teal:        "#0FC4A7",
  amber:       "#F5A623",
  red:         "#E8404A",
  navyDeep:    "#060C1F",
  navy:        "#0B1327",
  navyCard:    "#111A30",
  navyBorder:  "#1E2D4D",
  textPrimary: "#E8EDF8",
  textSecondary:"#7A8BB0",
  textMuted:   "#3D4E6E",
};

// ─── Pulse ring animation (CSS injected once) ─────────────────────────────────
const GLOBAL_STYLES = `
  @import url('https://fonts.googleapis.com/css2?family=Syne:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap');

  *, *::before, *::after { box-sizing: border-box; }

  :root {
    --violet: ${TOKEN.violet};
    --violet-light: ${TOKEN.violetLight};
    --teal: ${TOKEN.teal};
    --amber: ${TOKEN.amber};
    --red: ${TOKEN.red};
    --navy: ${TOKEN.navy};
    --navy-deep: ${TOKEN.navyDeep};
    --navy-card: ${TOKEN.navyCard};
    --navy-border: ${TOKEN.navyBorder};
  }

  body {
    background: ${TOKEN.navyDeep};
    color: ${TOKEN.textPrimary};
    font-family: 'Syne', sans-serif;
    -webkit-font-smoothing: antialiased;
    overflow-x: hidden;
  }

  /* City grid background pattern */
  .city-grid {
    background-image:
      linear-gradient(rgba(124, 92, 252, 0.04) 1px, transparent 1px),
      linear-gradient(90deg, rgba(124, 92, 252, 0.04) 1px, transparent 1px);
    background-size: 48px 48px;
  }

  /* Radial glow behind hero */
  .hero-glow {
    background: radial-gradient(ellipse 80% 60% at 50% 0%, rgba(124,92,252,0.18) 0%, transparent 70%);
  }

  /* Score pulse ring */
  @keyframes pulse-ring {
    0%   { transform: scale(0.9); opacity: 0.8; }
    50%  { transform: scale(1.1); opacity: 0.3; }
    100% { transform: scale(0.9); opacity: 0.8; }
  }
  .pulse-ring { animation: pulse-ring 2.4s ease-in-out infinite; }

  /* Shimmer on stat numbers */
  @keyframes count-up {
    from { opacity: 0; transform: translateY(12px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  .count-reveal { animation: count-up 0.6s ease forwards; }

  /* Staggered fade-slide for feature cards */
  @keyframes fade-slide-up {
    from { opacity: 0; transform: translateY(24px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  .fade-slide { animation: fade-slide-up 0.5s ease forwards; opacity: 0; }
  .delay-1 { animation-delay: 0.1s; }
  .delay-2 { animation-delay: 0.2s; }
  .delay-3 { animation-delay: 0.3s; }
  .delay-4 { animation-delay: 0.4s; }
  .delay-5 { animation-delay: 0.5s; }
  .delay-6 { animation-delay: 0.6s; }

  /* Hero text gradient */
  .gradient-text {
    background: linear-gradient(135deg, #A68DFE 0%, #7C5CFC 40%, #0FC4A7 100%);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    background-clip: text;
  }

  /* Scanline overlay (subtle depth) */
  .scanline::after {
    content: '';
    position: absolute;
    inset: 0;
    background: repeating-linear-gradient(
      0deg,
      transparent,
      transparent 2px,
      rgba(0,0,0,0.03) 2px,
      rgba(0,0,0,0.03) 4px
    );
    pointer-events: none;
  }

  /* Button hover glow */
  .btn-primary {
    background: var(--violet);
    transition: all 0.2s ease;
    box-shadow: 0 0 0 0 rgba(124,92,252,0.4);
  }
  .btn-primary:hover {
    background: var(--violet-light);
    box-shadow: 0 0 0 8px rgba(124,92,252,0.12), 0 4px 24px rgba(124,92,252,0.3);
    transform: translateY(-1px);
  }

  .btn-ghost {
    transition: all 0.2s ease;
    border: 1px solid var(--navy-border);
  }
  .btn-ghost:hover {
    border-color: var(--violet);
    color: var(--violet-light);
    background: rgba(124,92,252,0.06);
  }

  /* Card hover */
  .feature-card {
    transition: all 0.25s ease;
    border: 1px solid var(--navy-border);
  }
  .feature-card:hover {
    border-color: rgba(124,92,252,0.4);
    transform: translateY(-3px);
    box-shadow: 0 12px 40px rgba(0,0,0,0.3), 0 0 0 1px rgba(124,92,252,0.15);
  }

  /* Safety score ring */
  .score-ring-track { fill: none; stroke: rgba(124,92,252,0.12); }
  .score-ring-fill  { fill: none; stroke-linecap: round; transition: stroke-dashoffset 1.2s cubic-bezier(0.4,0,0.2,1); }

  /* Mono font for code-like elements */
  .mono { font-family: 'JetBrains Mono', monospace; }

  /* Nav blur */
  .nav-blur {
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    background: rgba(6, 12, 31, 0.85);
    border-bottom: 1px solid rgba(30,45,77,0.6);
  }

  /* Alert dot blink */
  @keyframes blink { 0%,100%{opacity:1} 50%{opacity:0.3} }
  .alert-dot { animation: blink 1.4s ease infinite; }

  /* Map placeholder shimmer */
  @keyframes shimmer {
    0%   { background-position: -400px 0; }
    100% { background-position: 400px 0; }
  }
  .shimmer {
    background: linear-gradient(90deg, transparent 25%, rgba(124,92,252,0.06) 50%, transparent 75%);
    background-size: 400px 100%;
    animation: shimmer 2s ease infinite;
  }

  /* Scroll down arrow */
  @keyframes bounce-down {
    0%, 100% { transform: translateY(0); }
    50%       { transform: translateY(6px); }
  }
  .bounce { animation: bounce-down 1.6s ease-in-out infinite; }

  /* Live incidents ticker */
  @keyframes ticker {
    0%   { transform: translateY(0); }
    30%  { transform: translateY(0); }
    33%  { transform: translateY(-100%); }
    63%  { transform: translateY(-100%); }
    66%  { transform: translateY(-200%); }
    96%  { transform: translateY(-200%); }
    100% { transform: translateY(-300%); }
  }
  .ticker-inner { animation: ticker 9s ease-in-out infinite; }
`;

// ─── SVG Icons ────────────────────────────────────────────────────────────────
const Icon = {
  Shield: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
    </svg>
  ),
  Map: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"/>
      <line x1="8" y1="2" x2="8" y2="18"/><line x1="16" y1="6" x2="16" y2="22"/>
    </svg>
  ),
  Alert: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
      <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
    </svg>
  ),
  Route: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/>
      <circle cx="18" cy="5" r="3"/>
    </svg>
  ),
  Bell: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
      <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
    </svg>
  ),
  Users: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
      <circle cx="9" cy="7" r="4"/>
      <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
      <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
    </svg>
  ),
  ChevronRight: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <polyline points="9 18 15 12 9 6"/>
    </svg>
  ),
  Search: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
    </svg>
  ),
  Phone: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 1.27h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L7.91 8.91a16 16 0 0 0 6 6l.91-.91a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
    </svg>
  ),
  ArrowDown: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/>
    </svg>
  ),
  Zap: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>
    </svg>
  ),
  Lock: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
      <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
    </svg>
  ),
  Globe: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="w-full h-full">
      <circle cx="12" cy="12" r="10"/>
      <line x1="2" y1="12" x2="22" y2="12"/>
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
    </svg>
  ),
};

// ─── Data ─────────────────────────────────────────────────────────────────────
const FEATURES: Array<{ icon: keyof typeof Icon; color: string; colorDim: string; title: string; desc: string; stat: string; href: string }> = [
  {
    icon: "Map",
    color: TOKEN.violet,
    colorDim: "rgba(124,92,252,0.12)",
    title: "Safety Scores",
    desc: "A 0–100 safety rating for any point in Pune, computed from 10 safety factors and adjusted for the time of day.",
    stat: "10 safety factors",
    href: "/dashboard",
  },
  {
    icon: "Alert",
    color: TOKEN.red,
    colorDim: "rgba(232,64,74,0.12)",
    title: "SOS Alert",
    desc: "Text up to 5 trusted contacts a map link to where you are and the nearest police station. SMS is simulated in this demo.",
    stat: "Up to 5 contacts",
    href: "/sos",
  },
  {
    icon: "Route",
    color: TOKEN.teal,
    colorDim: "rgba(15,196,167,0.12)",
    title: "Safe Route Planner",
    desc: "Get up to 3 routes ranked by safety score, not just distance. Every stretch is scored on the same 10 factors.",
    stat: "Up to 3 routes",
    href: "/routes",
  },
  {
    icon: "Search",
    color: TOKEN.amber,
    colorDim: "rgba(245,166,35,0.12)",
    title: "Place Search",
    desc: "Find an area, street or landmark in Pune and see its safety score before you set out.",
    stat: "OpenStreetMap search",
    href: "/search",
  },
  {
    icon: "Globe",
    color: TOKEN.violet,
    colorDim: "rgba(124,92,252,0.12)",
    title: "Crime Heatmap",
    desc: "See where incidents cluster across Pune and filter by type. This demo uses synthetic sample data.",
    stat: "Sample data",
    href: "/heatmap",
  },
  {
    icon: "Lock",
    color: TOKEN.teal,
    colorDim: "rgba(15,196,167,0.12)",
    title: "Community Reporting",
    desc: "Log in to report harassment or other incidents. Your name is never shown with a report.",
    stat: "Name kept private",
    href: "/report",
  },
];

// Invented examples, shown under a DEMO label.
const LIVE_INCIDENTS = [
  { type: "Harassment", area: "FC Road",       time: "4 min ago",  dot: TOKEN.amber },
  { type: "Theft",      area: "Budhwar Peth",  time: "11 min ago", dot: TOKEN.red },
  { type: "Stalking",   area: "Koregaon Park", time: "22 min ago", dot: TOKEN.red },
  { type: "Resolved",   area: "Kothrud",       time: "34 min ago", dot: TOKEN.teal },
];

// Example values, labelled as such on the page.
const WARD_SCORES = [
  { name: "Aundh",         score: 84, color: TOKEN.teal  },
  { name: "Baner",         score: 82, color: TOKEN.teal  },
  { name: "Kothrud",       score: 74, color: TOKEN.teal  },
  { name: "Koregaon Pk",   score: 66, color: TOKEN.violet},
  { name: "FC Road",       score: 52, color: TOKEN.amber },
  { name: "Hadapsar",      score: 48, color: TOKEN.amber },
  { name: "Ganj Peth",     score: 31, color: TOKEN.red   },
  { name: "Budhwar Peth",  score: 22, color: TOKEN.red   },
];

const STATS = [
  { value: "15",  label: "Police stations mapped", suffix: "" },
  { value: "14",  label: "Hospitals mapped",       suffix: "" },
  { value: "596", label: "Sample crime records",   suffix: "" },
  { value: "10",  label: "Safety factors",         suffix: "" },
];

// ─── Sub-components ───────────────────────────────────────────────────────────

// Written out, so `npm run check:links` can check them.
const NAV_LINKS = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "Heatmap",   href: "/heatmap" },
  { label: "Routes",    href: "/routes" },
  { label: "Report",    href: "/report" },
];

/** What to call the user: full name, else the email or phone they log in with. */
function describeUser(user: AuthUser) {
  const name    = user.fullName.trim();
  const contact = user.phone ?? user.email ?? "";
  const words   = name.split(/\s+/).filter(Boolean);
  const fallback = user.email?.split("@")[0] || user.phone || "Account";
  return {
    name:     name || fallback,
    first:    words[0] ?? fallback,
    contact,
    initials: words.length
      ? [words[0], ...(words.length > 1 ? [words[words.length - 1]] : [])].map(w => Array.from(w)[0]).join("").toUpperCase()
      : user.email ? user.email[0].toUpperCase() : user.phone?.slice(-2) ?? "?",
  };
}

function AccountMenu({ user }: { user: AuthUser }) {
  const logout = useAuthStore(s => s.logout);
  const { name, first, contact, initials } = describeUser(user);
  return (
    <HeaderMenu
      label={`Account menu for ${name}`}
      buttonClassName="flex items-center gap-2 h-9 rounded-full lg:pr-3 lg:border lg:border-[#1E2D4D] lg:hover:border-[#7C5CFC] transition-colors"
      header={
        <>
          <div className="text-sm font-semibold truncate" style={{ color: TOKEN.textPrimary }}>{name}</div>
          {contact && contact !== name && (
            <div className="mono text-xs truncate mt-0.5" style={{ color: TOKEN.textSecondary }}>{contact}</div>
          )}
        </>
      }
      items={[
        { label: "Dashboard",          href: "/dashboard" },
        { label: "Heatmap",            href: "/heatmap", className: "md:hidden" },
        { label: "Routes",             href: "/routes",  className: "md:hidden" },
        { label: "Profile",            href: "/profile" },
        { label: "Report an incident", href: "/report" },
        { label: "Log out",            onSelect: () => void logout(false, "/") },
      ]}
    >
      <span className="w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold text-white flex-shrink-0" style={{ background: TOKEN.violet }}>
        {initials}
      </span>
      <span className="hidden lg:block max-w-[96px] truncate text-sm font-semibold" style={{ color: TOKEN.textPrimary }}>{first}</span>
    </HeaderMenu>
  );
}

function Nav({ onCTAClick }: { onCTAClick: () => void }) {
  const authChecked = useAuthStore(s => s.authChecked);
  const user        = useAuthStore(s => (s.isAuthenticated ? s.user : null));
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const h = () => setScrolled(window.scrollY > 20);
    window.addEventListener("scroll", h, { passive: true });
    return () => window.removeEventListener("scroll", h);
  }, []);

  return (
    <nav
      className={`fixed top-0 left-0 right-0 z-50 transition-all duration-300 ${
        scrolled ? "nav-blur" : "bg-transparent"
      }`}
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
        {/* Logo */}
        <div className="flex items-center gap-2 sm:gap-3">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center"
            style={{ background: TOKEN.violet }}
          >
            <div className="w-4 h-4 text-white">
              <Icon.Shield />
            </div>
          </div>
          <span className="text-lg font-bold tracking-tight">
            Safe<span style={{ color: TOKEN.violet }}>Pune</span>
          </span>
          {/* Demo indicator: the crime data is sample data */}
          <div className="flex items-center gap-1.5 px-1.5 sm:px-2 py-0.5 rounded-full" style={{ background: "rgba(15,196,167,0.1)", border: "1px solid rgba(15,196,167,0.2)" }}>
            <div className="hidden min-[380px]:block w-1.5 h-1.5 rounded-full alert-dot" style={{ background: TOKEN.teal }} />
            <span className="mono text-xs" style={{ color: TOKEN.teal }}>DEMO</span>
          </div>
        </div>

        {/* Desktop nav links */}
        <div className="hidden md:flex items-center gap-6 text-sm" style={{ color: TOKEN.textSecondary }}>
          {NAV_LINKS.map(({ label, href }) => (
            <a key={href} href={href} className="hover:text-white transition-colors duration-200">
              {label}
            </a>
          ))}
        </div>

        {/* Account area: fixed width from lg up, so the links don't move when the login state arrives */}
        <div className="flex items-center justify-end gap-2 sm:gap-3 lg:w-[280px]">
          {!authChecked ? (
            <div className="h-9 w-36 md:w-56 rounded-lg" style={{ background: TOKEN.navyCard }} aria-hidden="true" data-testid="auth-placeholder" />
          ) : user ? (
            <>
              <a href="/dashboard" className="hidden sm:block text-sm px-5 py-2 rounded-lg font-semibold text-white btn-primary">
                Open map
              </a>
              <AccountMenu user={user} />
            </>
          ) : (
            <>
              <a
                href="/login"
                className="hidden md:block text-sm px-4 py-2 rounded-lg btn-ghost"
                style={{ color: TOKEN.textSecondary }}
              >
                Sign in
              </a>
              <button
                onClick={onCTAClick}
                className="text-sm px-3 sm:px-5 py-2 rounded-lg font-semibold text-white btn-primary whitespace-nowrap"
              >
                Get started
              </button>
              <div className="md:hidden">
                <HeaderMenu
                  label="Menu"
                  buttonClassName="w-9 h-9 rounded-lg flex items-center justify-center border border-[#1E2D4D] text-[#7A8BB0]"
                  items={[{ label: "Sign in", href: "/login" }, ...NAV_LINKS]}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="w-5 h-5" aria-hidden="true">
                    <path d="M4 7h16M4 12h16M4 17h16"/>
                  </svg>
                </HeaderMenu>
              </div>
            </>
          )}
        </div>
      </div>
    </nav>
  );
}

function ScoreRing({ score, size = 120, strokeWidth = 6 }: { score: number; size?: number; strokeWidth?: number }) {
  const radius = (size - strokeWidth * 2) / 2;
  const circumference = radius * 2 * Math.PI;
  const offset = circumference - (score / 100) * circumference;
  const color = score >= 61 ? TOKEN.teal : score >= 31 ? TOKEN.amber : TOKEN.red;

  return (
    <div className="relative" style={{ width: size, height: size }}>
      {/* Glow pulse behind ring */}
      <div
        className="absolute inset-0 rounded-full pulse-ring"
        style={{ background: `radial-gradient(circle, ${color}22 0%, transparent 70%)` }}
      />
      <svg width={size} height={size} className="rotate-[-90deg]">
        <circle
          className="score-ring-track"
          cx={size / 2} cy={size / 2} r={radius}
          strokeWidth={strokeWidth}
        />
        <circle
          className="score-ring-fill"
          cx={size / 2} cy={size / 2} r={radius}
          strokeWidth={strokeWidth}
          stroke={color}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-bold" style={{ color }}>{score}</span>
        <span className="text-xs mono" style={{ color: TOKEN.textSecondary }}>/ 100</span>
      </div>
    </div>
  );
}

function MiniMap() {
  // A stylised SVG city grid as illustration of the real map
  return (
    <div
      className="relative w-full rounded-2xl overflow-hidden scanline"
      style={{
        height: 340,
        background: TOKEN.navyCard,
        border: `1px solid ${TOKEN.navyBorder}`,
      }}
    >
      {/* Grid roads */}
      <svg className="absolute inset-0 w-full h-full opacity-30" viewBox="0 0 400 340" preserveAspectRatio="xMidYMid slice">
        {/* Horizontal roads */}
        {[60, 120, 180, 240, 300].map(y => (
          <line key={y} x1="0" y1={y} x2="400" y2={y} stroke={TOKEN.navyBorder} strokeWidth="8"/>
        ))}
        {/* Vertical roads */}
        {[80, 160, 240, 320].map(x => (
          <line key={x} x1={x} y1="0" x2={x} y2="340" stroke={TOKEN.navyBorder} strokeWidth="8"/>
        ))}
        {/* City blocks */}
        {[[10,10,60,40],[90,10,60,40],[170,10,60,40],[250,10,60,40],[330,10,60,40],
          [10,70,60,40],[90,70,60,40],[170,70,60,40],[250,70,60,40],[330,70,60,40]].map(([x,y,w,h],i) => (
          <rect key={i} x={x} y={y} width={w} height={h} fill="rgba(30,45,77,0.5)" rx="3"/>
        ))}
      </svg>

      {/* Heatmap blobs */}
      <div className="absolute inset-0">
        <div className="absolute rounded-full" style={{ width:120, height:90, left:'8%', top:'20%', background:'rgba(232,64,74,0.25)', filter:'blur(24px)' }}/>
        <div className="absolute rounded-full" style={{ width:90,  height:70, left:'55%', top:'45%', background:'rgba(245,166,35,0.2)', filter:'blur(20px)' }}/>
        <div className="absolute rounded-full" style={{ width:80,  height:60, left:'62%', top:'12%', background:'rgba(15,196,167,0.18)', filter:'blur(16px)' }}/>
        <div className="absolute rounded-full" style={{ width:100, height:80, left:'30%', top:'60%', background:'rgba(245,166,35,0.15)', filter:'blur(20px)' }}/>
        <div className="absolute rounded-full" style={{ width:70,  height:55, left:'72%', top:'65%', background:'rgba(15,196,167,0.2)', filter:'blur(14px)' }}/>
      </div>

      {/* Score markers */}
      {[
        { score: 22, label: "Budhwar Peth", left: "14%", top: "28%" },
        { score: 52, label: "FC Road",       left: "42%", top: "48%" },
        { score: 74, label: "Kothrud",       left: "62%", top: "18%" },
        { score: 84, label: "Aundh",         left: "74%", top: "68%" },
      ].map(m => {
        const color = m.score >= 61 ? TOKEN.teal : m.score >= 31 ? TOKEN.amber : TOKEN.red;
        return (
          <div key={m.label} className="absolute flex flex-col items-center gap-1" style={{ left: m.left, top: m.top, transform: "translate(-50%,-50%)" }}>
            <div
              className="w-11 h-11 rounded-full flex items-center justify-center text-sm font-bold shadow-lg"
              style={{ background: `${color}22`, border: `2px solid ${color}`, color }}
            >
              {m.score}
            </div>
            <div
              className="text-xs px-2 py-0.5 rounded-md whitespace-nowrap mono"
              style={{ background: TOKEN.navyCard, border: `1px solid ${TOKEN.navyBorder}`, color: TOKEN.textSecondary }}
            >
              {m.label}
            </div>
          </div>
        );
      })}

      {/* Legend */}
      <div
        className="absolute bottom-3 right-3 p-3 rounded-xl text-xs"
        style={{ background: "rgba(11,19,39,0.9)", border: `1px solid ${TOKEN.navyBorder}` }}
      >
        {[["#E8404A","High risk"],["#F5A623","Moderate"],["#0FC4A7","Safe"]].map(([c,l]) => (
          <div key={l} className="flex items-center gap-2 mb-1 last:mb-0">
            <div className="w-2.5 h-2.5 rounded-sm opacity-80" style={{ background: c }}/>
            <span style={{ color: TOKEN.textSecondary }}>{l}</span>
          </div>
        ))}
      </div>

      {/* Shimmer overlay when "loading" */}
      <div className="absolute inset-0 shimmer pointer-events-none"/>

      {/* "Open map" overlay */}
      <div className="absolute inset-0 flex items-center justify-center">
        <a
          href="/dashboard"
          className="flex items-center gap-2 px-5 py-3 rounded-xl font-semibold text-sm text-white btn-primary"
        >
          <div className="w-4 h-4"><Icon.Map /></div>
          Open map
        </a>
      </div>
    </div>
  );
}

function LiveIncidentTicker() {
  return (
    <div
      className="relative overflow-hidden rounded-xl px-4 py-3 flex items-center gap-3"
      style={{ background: TOKEN.navyCard, border: `1px solid ${TOKEN.navyBorder}`, height: 44 }}
    >
      <div className="flex items-center gap-1.5 flex-shrink-0">
        <div className="w-1.5 h-1.5 rounded-full alert-dot" style={{ background: TOKEN.red }}/>
        <span className="mono text-xs font-medium" style={{ color: TOKEN.red }}>DEMO</span>
      </div>
      <div className="h-4 w-px" style={{ background: TOKEN.navyBorder }}/>
      <div className="flex-1 overflow-hidden" style={{ height: 20 }}>
        <div className="ticker-inner">
          {[...LIVE_INCIDENTS, ...LIVE_INCIDENTS].map((inc, i) => (
            <div key={i} className="flex items-center gap-2 text-sm" style={{ height: 20 }}>
              <div className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: inc.dot }}/>
              <span style={{ color: TOKEN.textPrimary }}>{inc.type}</span>
              <span style={{ color: TOKEN.textSecondary }}>— {inc.area}</span>
              <span className="mono text-xs ml-auto flex-shrink-0" style={{ color: TOKEN.textMuted }}>{inc.time}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function StatCounter({ value, label, suffix }: { value: string | number; label: string; suffix?: string }) {
  const [displayed, setDisplayed] = useState("0");
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setDisplayed(typeof value === "number" ? String(value) : value);
          observer.disconnect();
        }
      },
      { threshold: 0.5 }
    );
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, [value]);

  return (
    <div ref={ref} className="text-center">
      <div className="text-4xl font-bold mb-1 count-reveal" style={{ color: TOKEN.textPrimary }}>
        <span className="gradient-text">{displayed}</span>
        <span style={{ color: TOKEN.violet }}>{suffix}</span>
      </div>
      <div className="text-sm" style={{ color: TOKEN.textSecondary }}>{label}</div>
    </div>
  );
}

function WardScoreBar({ name, score, color }: { name: string; score: number; color: string }) {
  const [width, setWidth] = useState(0);
  const ref = useRef(null);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) { setWidth(score); observer.disconnect(); } },
      { threshold: 0.3 }
    );
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, [score]);

  return (
    <div ref={ref} className="flex items-center gap-3">
      <div className="text-sm w-28 flex-shrink-0" style={{ color: TOKEN.textSecondary }}>{name}</div>
      <div className="flex-1 h-1.5 rounded-full overflow-hidden" style={{ background: "rgba(30,45,77,0.6)" }}>
        <div
          className="h-full rounded-full"
          style={{ width: `${width}%`, background: color, transition: "width 1s cubic-bezier(0.4,0,0.2,1)" }}
        />
      </div>
      <div className="mono text-sm w-8 text-right font-medium" style={{ color }}>{score}</div>
    </div>
  );
}

// ─── Main Home Page Component ─────────────────────────────────────────────────
export default function HomePage() {
  const [searchValue, setSearchValue] = useState("");
  const searchRef = useRef<HTMLFormElement | null>(null);

  function handleCTAClick() {
    searchRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => searchRef.current?.querySelector("input")?.focus(), 600);
  }

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    if (searchValue.trim()) {
      window.location.href = `/search?q=${encodeURIComponent(searchValue.trim())}`;
    }
  }

  return (
    <>
      {/* Inject global styles */}
      <style dangerouslySetInnerHTML={{ __html: GLOBAL_STYLES }} />

      <div className="min-h-screen city-grid" style={{ background: TOKEN.navyDeep }}>
        <Nav onCTAClick={handleCTAClick} />

        {/* ── HERO ────────────────────────────────────────────────────────── */}
        <section className="relative min-h-screen flex flex-col items-center justify-center px-6 pt-20 pb-16">
          {/* Radial glow */}
          <div className="hero-glow absolute inset-0 pointer-events-none"/>

          {/* Decorative corner lines */}
          <div className="absolute top-20 left-8 w-16 h-16 border-t border-l opacity-20" style={{ borderColor: TOKEN.violet }}/>
          <div className="absolute top-20 right-8 w-16 h-16 border-t border-r opacity-20" style={{ borderColor: TOKEN.violet }}/>
          <div className="absolute bottom-20 left-8 w-16 h-16 border-b border-l opacity-20" style={{ borderColor: TOKEN.violet }}/>
          <div className="absolute bottom-20 right-8 w-16 h-16 border-b border-r opacity-20" style={{ borderColor: TOKEN.violet }}/>

          {/* Badge */}
          <div
            className="fade-slide flex items-center gap-2 px-4 py-1.5 rounded-full mb-8 text-sm font-medium"
            style={{
              background: "rgba(124,92,252,0.1)",
              border: `1px solid rgba(124,92,252,0.25)`,
              color: TOKEN.violetLight,
            }}
          >
            <div className="w-1.5 h-1.5 rounded-full alert-dot" style={{ background: TOKEN.teal }}/>
            Women's safety map for Pune · demo with sample data
          </div>

          {/* Headline */}
          <h1 className="fade-slide delay-1 text-center font-extrabold leading-none mb-6 max-w-4xl" style={{ fontSize: "clamp(2.5rem, 7vw, 5.5rem)" }}>
            <span className="gradient-text">Know before</span>
            <br />
            <span style={{ color: TOKEN.textPrimary }}>you go.</span>
          </h1>

          {/* Sub-headline */}
          <p
            className="fade-slide delay-2 text-center max-w-2xl mb-10 leading-relaxed"
            style={{ fontSize: "clamp(1rem, 2vw, 1.2rem)", color: TOKEN.textSecondary }}
          >
            SafePune combines 10 safety factors, including crime records, community
            reports, street lighting and distance to police, into a single
            safety score for any point in Pune.
          </p>

          {/* Search bar */}
          <form
            ref={searchRef}
            onSubmit={handleSearchSubmit}
            className="fade-slide delay-3 w-full max-w-xl mb-6"
          >
            <div
              className="flex items-center gap-3 px-4 py-3 rounded-2xl"
              style={{
                background: TOKEN.navyCard,
                border: `1px solid ${TOKEN.navyBorder}`,
                boxShadow: "0 0 0 0 rgba(124,92,252,0)",
                transition: "box-shadow 0.2s ease",
              }}
              onFocus={e => e.currentTarget.style.boxShadow = "0 0 0 3px rgba(124,92,252,0.2)"}
              onBlur={e => e.currentTarget.style.boxShadow = "0 0 0 0 rgba(124,92,252,0)"}
            >
              <div className="w-5 h-5 flex-shrink-0" style={{ color: TOKEN.textMuted }}>
                <Icon.Search />
              </div>
              <input
                type="text"
                value={searchValue}
                onChange={e => setSearchValue(e.target.value)}
                placeholder="Search any location in Pune…"
                className="flex-1 min-w-0 bg-transparent outline-none text-base"
                style={{ color: TOKEN.textPrimary, fontFamily: "Syne, sans-serif" }}
              />
              <button
                type="submit"
                className="flex-shrink-0 px-4 py-2 rounded-xl text-sm font-semibold text-white btn-primary"
                style={{ background: TOKEN.violet }}
              >
                Check score
              </button>
            </div>
          </form>

          {/* Quick location chips */}
          <div className="fade-slide delay-4 flex flex-wrap gap-2 justify-center mb-12">
            {["Kothrud", "FC Road", "Koregaon Park", "Aundh", "Baner", "Hadapsar"].map(area => (
              <button
                key={area}
                onClick={() => window.location.href = `/search?q=${area}`}
                className="px-3 py-1.5 rounded-lg text-sm btn-ghost"
                style={{ color: TOKEN.textSecondary }}
              >
                {area}
              </button>
            ))}
          </div>

          {/* Live ticker */}
          <div className="fade-slide delay-5 w-full max-w-xl mb-8">
            <LiveIncidentTicker />
          </div>

          {/* Scroll indicator */}
          <div className="bounce w-5 h-5 opacity-30" style={{ color: TOKEN.textSecondary }}>
            <Icon.ArrowDown />
          </div>
        </section>

        {/* ── STATS STRIP ─────────────────────────────────────────────────── */}
        <section
          className="py-16 px-6"
          style={{ borderTop: `1px solid ${TOKEN.navyBorder}`, borderBottom: `1px solid ${TOKEN.navyBorder}` }}
        >
          <div className="max-w-5xl mx-auto grid grid-cols-2 md:grid-cols-4 gap-8">
            {STATS.map(s => (
              <StatCounter key={s.label} {...s} />
            ))}
          </div>
        </section>

        {/* ── MAP + SCORES PANEL ───────────────────────────────────────────── */}
        <section className="py-20 px-6">
          <div className="max-w-6xl mx-auto">
            <div className="grid md:grid-cols-2 gap-10 items-start">
              {/* Left — Map */}
              <div>
                <div className="flex items-center gap-2 mb-3">
                  <div className="w-1 h-5 rounded-full" style={{ background: TOKEN.violet }}/>
                  <span className="mono text-sm font-medium" style={{ color: TOKEN.violet }}>CITY VIEW</span>
                </div>
                <h2 className="text-3xl font-bold mb-4" style={{ color: TOKEN.textPrimary }}>
                  Pune safety at a glance
                </h2>
                <p className="mb-6 leading-relaxed" style={{ color: TOKEN.textSecondary }}>
                  Score bubbles rate an area from 0 to 100. The heatmap colours show
                  where incidents cluster. This preview is an illustration.
                </p>
                <MiniMap />
              </div>

              {/* Right — Ward scores */}
              <div>
                <div className="flex items-center gap-2 mb-3">
                  <div className="w-1 h-5 rounded-full" style={{ background: TOKEN.teal }}/>
                  <span className="mono text-sm font-medium" style={{ color: TOKEN.teal }}>EXAMPLE SCORES</span>
                </div>
                <h2 className="text-3xl font-bold mb-4" style={{ color: TOKEN.textPrimary }}>
                  How areas compare
                </h2>
                <p className="mb-8 leading-relaxed" style={{ color: TOKEN.textSecondary }}>
                  Example scores for eight areas. Open the map for the computed ones.
                </p>

                {/* Score bars */}
                <div className="space-y-5 mb-8">
                  {WARD_SCORES.map(w => (
                    <WardScoreBar key={w.name} {...w} />
                  ))}
                </div>

                {/* Score legend */}
                <div
                  className="flex items-center gap-6 p-4 rounded-xl text-sm"
                  style={{ background: TOKEN.navyCard, border: `1px solid ${TOKEN.navyBorder}` }}
                >
                  {[
                    ["81–100", "Very safe", TOKEN.teal],
                    ["61–80",  "Safe",      TOKEN.teal],
                    ["31–60",  "Moderate",  TOKEN.amber],
                    ["0–30",   "High risk", TOKEN.red],
                  ].map(([range, label, color]) => (
                    <div key={range} className="flex items-center gap-1.5">
                      <div className="w-2 h-2 rounded-full" style={{ background: color }}/>
                      <span className="mono text-xs" style={{ color: TOKEN.textSecondary }}>{range}</span>
                    </div>
                  ))}
                </div>

                {/* Your area score widget */}
                <div
                  className="mt-6 p-5 rounded-2xl flex items-center gap-5"
                  style={{ background: TOKEN.navyCard, border: `1px solid ${TOKEN.navyBorder}` }}
                >
                  <ScoreRing score={74} size={88} strokeWidth={5} />
                  <div>
                    <div className="text-sm mb-1" style={{ color: TOKEN.textSecondary }}>Example area</div>
                    <div className="text-lg font-bold mb-1" style={{ color: TOKEN.textPrimary }}>Kothrud</div>
                    <div
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold"
                      style={{ background: `${TOKEN.teal}18`, color: TOKEN.teal }}
                    >
                      <div className="w-1.5 h-1.5 rounded-full" style={{ background: TOKEN.teal }}/>
                      Safe
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── FEATURES GRID ───────────────────────────────────────────────── */}
        <section className="py-20 px-6" style={{ borderTop: `1px solid ${TOKEN.navyBorder}` }}>
          <div className="max-w-6xl mx-auto">
            <div className="text-center mb-14">
              <div className="flex items-center justify-center gap-2 mb-4">
                <div className="w-1 h-5 rounded-full" style={{ background: TOKEN.violet }}/>
                <span className="mono text-sm font-medium" style={{ color: TOKEN.violet }}>CAPABILITIES</span>
                <div className="w-1 h-5 rounded-full" style={{ background: TOKEN.violet }}/>
              </div>
              <h2 className="text-4xl font-bold mb-4" style={{ color: TOKEN.textPrimary }}>
                Everything you need to move <span className="gradient-text">safely</span>
              </h2>
              <p className="max-w-xl mx-auto" style={{ color: TOKEN.textSecondary }}>
                Built for women in Pune: check a place, plan a safer route,
                report an incident and call for help.
              </p>
            </div>

            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-5">
              {FEATURES.map((f, i) => (
                <a
                  key={f.title}
                  href={f.href}
                  className={`feature-card p-6 rounded-2xl cursor-pointer block fade-slide delay-${i + 1}`}
                  style={{ background: TOKEN.navyCard, textDecoration: "none" }}
                >
                  {/* Icon */}
                  <div
                    className="w-11 h-11 rounded-xl flex items-center justify-center mb-5"
                    style={{ background: f.colorDim }}
                  >
                    <div className="w-5 h-5" style={{ color: f.color }}>
                      {Icon[f.icon] && <>{Icon[f.icon]()}</>}
                    </div>
                  </div>

                  {/* Stat chip */}
                  <div
                    className="inline-block px-2.5 py-0.5 rounded-md mono text-xs font-medium mb-3"
                    style={{ background: `${f.color}15`, color: f.color }}
                  >
                    {f.stat}
                  </div>

                  <h3 className="text-base font-bold mb-2" style={{ color: TOKEN.textPrimary }}>{f.title}</h3>
                  <p className="text-sm leading-relaxed mb-4" style={{ color: TOKEN.textSecondary }}>{f.desc}</p>

                  <div className="flex items-center gap-1 text-sm font-medium" style={{ color: f.color }}>
                    Learn more <div className="w-3 h-3"><Icon.ChevronRight /></div>
                  </div>
                </a>
              ))}
            </div>
          </div>
        </section>

        {/* ── SOS CTA ─────────────────────────────────────────────────────── */}
        <section className="py-20 px-6" style={{ borderTop: `1px solid ${TOKEN.navyBorder}` }}>
          <div className="max-w-4xl mx-auto">
            <div
              className="relative rounded-3xl p-10 md:p-14 overflow-hidden"
              style={{ background: "linear-gradient(135deg, rgba(232,64,74,0.12) 0%, rgba(124,92,252,0.08) 100%)", border: `1px solid rgba(232,64,74,0.2)` }}
            >
              {/* Background glow */}
              <div className="absolute top-0 left-1/2 -translate-x-1/2 -translate-y-1/2 w-64 h-64 rounded-full" style={{ background: "rgba(232,64,74,0.08)", filter: "blur(40px)", pointerEvents: "none" }}/>

              <div className="relative flex flex-col md:flex-row items-center gap-8">
                {/* SOS ring visual */}
                <div className="relative flex-shrink-0">
                  <div className="absolute inset-0 rounded-full" style={{ background: "rgba(232,64,74,0.1)", animation: "pulse-ring 2s ease infinite" }}/>
                  <div
                    className="w-24 h-24 rounded-full flex items-center justify-center text-white font-black text-2xl relative z-10"
                    style={{ background: TOKEN.red, boxShadow: `0 0 40px rgba(232,64,74,0.4)` }}
                  >
                    SOS
                  </div>
                </div>

                <div className="flex-1 text-center md:text-left">
                  <h2 className="text-3xl font-bold mb-3" style={{ color: TOKEN.textPrimary }}>
                    Emergency? Hold for SOS.
                  </h2>
                  <p className="mb-6 leading-relaxed" style={{ color: TOKEN.textSecondary }}>
                    Hold the SOS button to text up to 5 trusted contacts a map link to
                    where you are. You also see the nearest police station and a button
                    to call 112. SafePune does not alert the police, and SMS is simulated
                    in this demo.
                  </p>
                  <div className="flex flex-wrap gap-3 justify-center md:justify-start">
                    <a
                      href="/profile#contacts"
                      className="flex items-center gap-2 px-6 py-3 rounded-xl font-bold text-white"
                      style={{ background: TOKEN.red, boxShadow: "0 4px 24px rgba(232,64,74,0.3)", transition: "all 0.2s ease" }}
                      onMouseEnter={e => { e.currentTarget.style.transform="translateY(-2px)"; e.currentTarget.style.boxShadow="0 8px 32px rgba(232,64,74,0.4)"; }}
                      onMouseLeave={e => { e.currentTarget.style.transform=""; e.currentTarget.style.boxShadow="0 4px 24px rgba(232,64,74,0.3)"; }}
                    >
                      <div className="w-4 h-4"><Icon.Phone /></div>
                      Set up SOS contacts
                    </a>
                    <a
                      href="/learn-more"
                      className="flex items-center gap-2 px-6 py-3 rounded-xl font-semibold btn-ghost"
                      style={{ color: TOKEN.textSecondary }}
                    >
                      How SOS works
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── TRUST STRIP ─────────────────────────────────────────────────── */}
        <section className="py-14 px-6" style={{ borderTop: `1px solid ${TOKEN.navyBorder}` }}>
          <div className="max-w-5xl mx-auto text-center">
            <p className="mb-8 text-sm uppercase tracking-widest font-medium" style={{ color: TOKEN.textMuted }}>
              Built with open data and tools
            </p>
            <div className="flex flex-wrap gap-6 justify-center items-center">
              {[
                "OpenStreetMap",
                "OpenFreeMap",
                "MapLibre",
                "Valhalla routing",
                "Photon search",
                "PostGIS",
              ].map(org => (
                <div
                  key={org}
                  className="px-4 py-2 rounded-lg text-sm font-medium"
                  style={{
                    background: TOKEN.navyCard,
                    border: `1px solid ${TOKEN.navyBorder}`,
                    color: TOKEN.textSecondary,
                  }}
                >
                  {org}
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── FOOTER ──────────────────────────────────────────────────────── */}
        <footer
          className="py-10 px-6"
          style={{ borderTop: `1px solid ${TOKEN.navyBorder}` }}
        >
          <div className="max-w-6xl mx-auto flex flex-col md:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ background: TOKEN.violet }}>
                <div className="w-4 h-4 text-white"><Icon.Shield /></div>
              </div>
              <span className="font-bold">Safe<span style={{ color: TOKEN.violet }}>Pune</span></span>
            </div>
            <p className="text-sm text-center" style={{ color: TOKEN.textMuted }}>
              Built for the women of Pune. Demo version: the crime data is synthetic.
            </p>
            <div className="flex gap-4 text-sm" style={{ color: TOKEN.textSecondary }}>
              <a href="/privacy" className="hover:text-white transition-colors">Privacy</a>
              <a href="/terms"   className="hover:text-white transition-colors">Terms</a>
            </div>
          </div>
        </footer>
      </div>
    </>
  );
}