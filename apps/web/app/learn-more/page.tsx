/**
 * SafePune — How SOS works (public, static)
 * FILE: apps/web/app/learn-more/page.tsx
 *
 * Every statement here describes the code: apps/api/src/services/sos.service.ts
 * (messages, who can watch), app/(auth)/sos/page.tsx (hold, countdown, buttons)
 * and stores/sos-store.ts (updates every 5 s). Change them together.
 */

import type { Metadata } from 'next';
import InfoPage, { BulletList, LinkButton, Section } from '@/components/site/InfoPage';

export const metadata: Metadata = {
  title:       'How SOS works',
  description: 'What the SafePune SOS button does, step by step: who is told, what they see, how to end or cancel an alert, and what it cannot do.',
};

const STEPS = [
  {
    title: 'Add your trusted contacts',
    body:  'Log in and add up to 5 people in your Profile. They don’t need the app: they are told by SMS.',
  },
  {
    title: 'Hold the red SOS button',
    body:  'Hold it for about 1.5 seconds. A 5-second countdown starts. Tap Cancel and nothing is sent, or tap Send now to skip the wait.',
  },
  {
    title: 'Your contacts get an SMS',
    body:  'It has your name, a map link to where you were when the alert was sent, and the nearest police station in our data with its phone number and distance. It also tells them to call 112 if they can’t reach you. While the alert is active and SafePune is open, your phone sends your location to SafePune about every 5 seconds.',
  },
  {
    title: 'Tap “I’m safe now” to end it',
    body:  'Location updates stop, and your contacts get a second SMS saying you have marked yourself safe. If it was a false alarm, tap Cancel twice instead: they are told no action is needed.',
  },
];

export default function LearnMorePage() {
  return (
    <InfoPage
      title="How SOS works"
      intro="One button tells the people you trust that you need help and where you are. Here is exactly what it does, and what it doesn’t."
    >
      <p className="mt-6 px-4 py-3 rounded-xl border border-[#E8404A]/40 bg-[#E8404A]/10 leading-relaxed">
        <strong>In danger right now?</strong>{' '}
        <a href="tel:112" className="font-semibold text-[#FF8F96] underline underline-offset-2">Call 112</a> first.
        SafePune does not alert the police or any emergency service.
      </p>

      <Section title="Step by step">
        <ol className="space-y-4">
          {STEPS.map((s, i) => (
            <li key={s.title} className="flex gap-4 p-4 sm:p-5 rounded-2xl bg-[#111A30] border border-[#1E2D4D]">
              <span className="w-9 h-9 flex-shrink-0 rounded-full flex items-center justify-center font-bold text-white bg-[#7C5CFC]" aria-hidden="true">{i + 1}</span>
              <div className="min-w-0">
                <h3 className="font-bold text-lg">{s.title}</h3>
                <p className="mt-1 leading-relaxed text-[#B4C0DC]">{s.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="Also on the SOS screen">
        <BulletList items={[
          <><strong className="text-[#E8EDF8]">Call 112.</strong> A button that opens your phone’s dialler, before and during an alert. It works without mobile data, as long as your phone can make calls.</>,
          <><strong className="text-[#E8EDF8]">Fake call.</strong> While an alert is active, you can show a pretend incoming call to give yourself a reason to step away.</>,
        ]} />
      </Section>

      <Section title="What it can’t do">
        <BulletList items={[
          'This is a demo: SMS messages are simulated. They are printed in the server log and don’t reach real phones.',
          'It doesn’t replace calling 112 or going to the police. The police station in the SMS is there for your contacts to call; the station itself is not told.',
          'It needs you to be logged in, with location permission and an internet connection. An alert can’t be sent offline.',
          'It only covers Pune. Outside the city, the alert is not sent.',
          'Location updates stop if you close SafePune, lose your connection or turn off location. The alert itself stays active until you end it.',
          'With no contacts added, nobody is told.',
        ]} />
      </Section>

      <Section title="Who sees what">
        <BulletList items={[
          <><strong className="text-[#E8EDF8]">Your contacts</strong> see only the SMS messages. The map link shows one fixed spot, where you were when the alert was sent. It doesn’t follow you, and it keeps working after the alert ends.</>,
          <><strong className="text-[#E8EDF8]">You and SafePune’s admins and moderators</strong> can see an alert and its location updates. Your contacts can’t.</>,
          <><strong className="text-[#E8EDF8]">After it ends</strong>, no more locations are collected. The alert and the locations already sent stay stored in SafePune’s database.</>,
          'You can cancel during the countdown, before anything is sent, or at any time while the alert is active.',
        ]} />
      </Section>

      <div className="mt-12 flex flex-col sm:flex-row gap-3">
        <LinkButton href="/profile#contacts" primary>Set up SOS contacts</LinkButton>
        <LinkButton href="/">Back to home</LinkButton>
      </div>
    </InfoPage>
  );
}
