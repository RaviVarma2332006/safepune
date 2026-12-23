/** @type {import('next').NextConfig} */
const nextConfig = {
  // Build output folder. Override with NEXT_DIST_DIR (e.g. NEXT_DIST_DIR=.next-build
  // npm run build) to build without touching the dev server's .next folder.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
  eslint: {
    // No ESLint config exists for the web app yet; type safety is enforced by tsc.
    ignoreDuringBuilds: true,
  },
};

module.exports = nextConfig;
