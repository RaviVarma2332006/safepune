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
      <Section title="What leaves the app">
        <BulletList items={[
          <><strong className="text-[#E8EDF8]">SOS.</strong> If you raise an SOS, your contacts are sent an SMS with your name and a map link to where the alert was sent. In this demo, SMS is simulated. Later location updates stay in SafePune, where you and its admins and moderators can see them. See <a href="/learn-more" className="text-[#A68DFE] underline underline-offset-2">How SOS works</a>.</>,
          <><strong className="text-[#E8EDF8]">Place searches and routes.</strong> These use public OpenStreetMap-based services: Photon and Nominatim for places, Valhalla for routes. Our server sends them your search text or the coordinates you choose, but not your account.</>,
          <><strong className="text-[#E8EDF8]">The map.</strong> Your browser loads map tiles from OpenFreeMap and a font from Google. They see your IP address, and OpenFreeMap sees which area you look at, but not your account.</>,
        ]} />
      </Section>
      <Section title="What others see in the app">
        <BulletList items={[
          'The description, type, time and approximate place of a report appear in the public feed. Your name and phone number don’t. Moderators can see the account ID behind a report.',
        ]} />
      </Section>
      <Section title="What we don’t do">
        <BulletList items={['SafePune shows no ads and doesn’t sell your data.']} />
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
