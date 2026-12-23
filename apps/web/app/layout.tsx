// apps/web/app/layout.tsx
import type { Metadata, Viewport } from 'next';
import { Space_Grotesk, Inter, JetBrains_Mono } from 'next/font/google';
// @ts-ignore
import './globals.css';
import Providers from './providers';
import SwRegistration from '@/components/SwRegistration';

const spaceGrotesk = Space_Grotesk({
  subsets:  ['latin'],
  variable: '--font-display',
  weight:   ['400', '500', '600', '700'],
  display:  'swap',
});

const inter = Inter({
  subsets:  ['latin'],
  variable: '--font-sans',
  weight:   ['400', '500'],
  display:  'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets:  ['latin'],
  variable: '--font-mono',
  weight:   ['400', '500'],
  display:  'swap',
});

export const metadata: Metadata = {
  title: {
    default:  "SafePune — Women's Safety Intelligence",
    template: '%s · SafePune',
  },
  description:
    'Real-time safety scores, crime heatmaps, and one-tap SOS for women in Pune, Maharashtra.',
  manifest: '/manifest.json',
  appleWebApp: {
    capable:        true,
    statusBarStyle: 'black-translucent',
    title:          'SafePune',
  },
};

export const viewport: Viewport = {
  width:           'device-width',
  initialScale:    1,
  maximumScale:    1,
  userScalable:    false,
  themeColor:      '#0E1117',
  colorScheme:     'dark',
  viewportFit:     'cover',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${spaceGrotesk.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body className="font-sans bg-[#0E1117] text-[#F0F0F0] overflow-x-hidden antialiased">
        <SwRegistration />
        <Providers>
          {children}
        </Providers>
      </body>
    </html>
  );
}