// apps/web/app/layout.tsx
import type { Metadata, Viewport } from 'next';
import { Space_Grotesk, Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import Providers from './providers';
import SwRegistration from '@/components/SwRegistration';
import { THEME_COLOR, THEME_SCRIPT } from '@/lib/theme-script';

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
    'Safety scores, a crime heatmap, safer routes and an SOS button for women in Pune, Maharashtra. Demo with sample data.',
  manifest: '/manifest.json',
  applicationName: 'SafePune',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '16x16 32x32 48x48' },
      { url: '/logo.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  // `capable: false` on purpose: Next 14 defaults it to true and then renders
  // the deprecated apple-mobile-web-app-capable tag. The standard
  // mobile-web-app-capable tag is added under `other`; iOS 16.4+ reads
  // display: standalone from the manifest. Title and status-bar style are
  // still used by iOS when launched from the home screen.
  appleWebApp: {
    capable:        false,
    statusBarStyle: 'black-translucent',
    title:          'SafePune',
  },
  other: {
    'mobile-web-app-capable': 'yes',
  },
};

export const viewport: Viewport = {
  width:           'device-width',
  initialScale:    1,
  maximumScale:    1,
  userScalable:    false,
  // For the system setting; ThemeSync corrects both when the user picks a theme.
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: THEME_COLOR.light },
    { media: '(prefers-color-scheme: dark)',  color: THEME_COLOR.dark },
  ],
  colorScheme:     'light dark',   // the exact one is set with the theme in globals.css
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
      suppressHydrationWarning   // data-theme is set by THEME_SCRIPT before React starts
      className={`${spaceGrotesk.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="font-sans bg-canvas text-body overflow-x-hidden antialiased">
        <SwRegistration />
        <Providers>
          {children}
        </Providers>
      </body>
    </html>
  );
}