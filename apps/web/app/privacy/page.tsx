/**
 * SafePune — Privacy (public, static). A plain description of the demo, not a
 * legal policy. FILE: apps/web/app/privacy/page.tsx
 */

import type { Metadata } from 'next';
import InfoPage, { BulletList, LinkButton, Section } from '@/components/site/InfoPage';

export const metadata: Metadata = {
  title:       'Privacy',
  description: 'What the SafePune demo stores, and who can see it.',
};

export default function PrivacyPage() {
  return (
    <InfoPage
      title="Privacy"
      intro="SafePune is a demo project that runs on sample data. This page describes what the demo does. It is a placeholder, not a formal privacy policy."
    >
      <Section title="What is stored">
        <BulletList items={[
          'Only what you enter or do in the app: your phone number or email, your name, your trusted contacts, the reports you submit, and any SOS alerts with their locations.',
          'For each login, a session record with technical details such as your IP address and browser. Cookies keep you logged in.',
          'The crime data is synthetic, and the police stations and hospitals are a sample set.',
        ]} />
      </Section>
      <Section title="Who can see it">
        <BulletList items={[
          'Reports: the description, type, time and approximate place appear in the public feed. Your name and phone number don’t. Moderators can see the account ID behind a report.',
          <>SOS: your contacts get an SMS, which this demo only simulates. See <a href="/learn-more" className="text-[#A68DFE] underline underline-offset-2">How SOS works</a>.</>,
        ]} />
      </Section>
      <Section title="Outside services">
        <BulletList items={[
          'Your browser loads the map from OpenFreeMap and a font from Google.',
          'To find places and plan routes, our server sends your search text and the points you choose to OpenStreetMap-based services (Photon, Nominatim and Valhalla), without your name or account.',
        ]} />
      </Section>
      <Section title="Please use test details">
        <p className="leading-relaxed text-[#B4C0DC]">
          This is a demo, so please don’t enter anything sensitive. You can edit your profile and delete your
          contacts in the app, but there is no button yet to delete an account or a report.
        </p>
      </Section>
      <div className="mt-12 flex"><LinkButton href="/">Back to home</LinkButton></div>
    </InfoPage>
  );
}
