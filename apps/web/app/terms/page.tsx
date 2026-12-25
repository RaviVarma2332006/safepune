/**
 * SafePune — Terms (public, static). An honest placeholder, not a legal
 * document. FILE: apps/web/app/terms/page.tsx
 */

import type { Metadata } from 'next';
import InfoPage, { BulletList, LinkButton, Section } from '@/components/site/InfoPage';

export const metadata: Metadata = {
  title:       'Terms',
  description: 'SafePune is a demo project with sample data. What that means when you use it.',
};

export default function TermsPage() {
  return (
    <InfoPage
      title="Terms"
      intro="SafePune is a demo project, not a public service. This page is a placeholder, not a legal agreement."
    >
      <Section title="Please keep in mind">
        <BulletList items={[
          'Safety scores, the heatmap and route rankings are based on synthetic sample data. Don’t use them to decide whether a real place is safe.',
          'SOS messages are simulated and don’t reach real phones. In an emergency, call 112.',
          'Reports go into a public feed. Don’t include names, phone numbers or false accusations, and mark practice reports as tests.',
          'The demo can change, stop or be reset at any time, and its data can be deleted.',
        ]} />
      </Section>
      <Section title="Your data">
        <p className="leading-relaxed text-site-body">
          The demo stores only what you enter or do in the app, plus basic login details. See{' '}
          <a href="/privacy" className="text-brand-soft underline underline-offset-2">Privacy</a>.
        </p>
      </Section>
      <div className="mt-12 flex"><LinkButton href="/">Back to home</LinkButton></div>
    </InfoPage>
  );
}
