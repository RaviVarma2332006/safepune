/**
 * SafePune — 404 page (app/not-found.tsx): unknown URLs and notFound() calls.
 */

import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="min-h-screen flex items-center justify-center px-6 bg-[#0E1117]">
      <div className="w-full max-w-sm flex flex-col items-center gap-6 text-center">
        <p className="text-5xl font-bold font-mono text-violet-400" aria-hidden="true">404</p>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Page not found</h1>
          <p className="mt-2 text-sm text-gray-500 leading-relaxed">
            This page doesn&rsquo;t exist. The safety map is the best place to start.
          </p>
        </div>
        <Link
          href="/dashboard"
          className="w-full h-12 rounded-2xl font-semibold text-sm flex items-center justify-center
            bg-violet-600 hover:bg-violet-500 text-white
            focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
        >
          Back to the map
        </Link>
      </div>
    </main>
  );
}
