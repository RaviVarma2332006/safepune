/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  eslint: {
    // No ESLint config exists for the web app yet; type safety is enforced by tsc.
    ignoreDuringBuilds: true,
  },
};

module.exports = nextConfig;
