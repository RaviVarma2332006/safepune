/**
 * SafePune — SMS sender
 * ======================
 * `sns.sendSms(phoneE164, message)` — resolves when the message is handed to
 * the provider, throws on failure (auth.service wraps it in OtpSendFailedError).
 *
 * Provider is chosen by env SMS_PROVIDER (see lib/env.ts):
 *   console — prints the message in a boxed block in the API terminal.
 *             Default outside production; refused in production by env.ts.
 *   sns     — AWS SNS direct-to-phone publish. The AWS SDK is imported lazily,
 *             so development never loads it.
 */

import { env } from '@/lib/env';

export interface SmsSender {
  sendSms(phoneE164: string, message: string): Promise<void>;
}

// ── console provider ─────────────────────────────────────────────────────────

const consoleSender: SmsSender = {
  async sendSms(phoneE164, message) {
    const lines = [
      'SMS (SMS_PROVIDER=console, not actually sent)',
      `To:   ${phoneE164}`,
      `Time: ${new Date().toISOString()}`,
      '',
      ...wrap(message, 64),
    ];
    const width = Math.max(...lines.map((l) => l.length));
    const bar   = '═'.repeat(width + 2);
    const out   = [
      `╔${bar}╗`,
      ...lines.map((l) => `║ ${l.padEnd(width)} ║`),
      `╚${bar}╝`,
    ];
    // Plain stdout on purpose: the box must stay readable, not be JSON-encoded
    // by the structured logger.
    console.log(`\n${out.join('\n')}\n`);
  },
};

function wrap(text: string, max: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (current && current.length + 1 + word.length > max) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

// ── sns provider ─────────────────────────────────────────────────────────────

type SnsModule = typeof import('@aws-sdk/client-sns');
let snsClientPromise: Promise<{ mod: SnsModule; client: InstanceType<SnsModule['SNSClient']> }> | null = null;

function getSnsClient() {
  if (!snsClientPromise) {
    snsClientPromise = import('@aws-sdk/client-sns').then((mod) => ({
      mod,
      // Credentials come from the default AWS chain (env vars, profile, IAM role).
      client: new mod.SNSClient({ region: env.AWS_REGION }),
    }));
  }
  return snsClientPromise;
}

const awsSnsSender: SmsSender = {
  async sendSms(phoneE164, message) {
    const { mod, client } = await getSnsClient();
    await client.send(new mod.PublishCommand({
      PhoneNumber: phoneE164,
      Message:     message,
      MessageAttributes: {
        'AWS.SNS.SMS.SMSType': { DataType: 'String', StringValue: 'Transactional' },
      },
    }));
  },
};

// ── export ───────────────────────────────────────────────────────────────────

export const sns: SmsSender = env.SMS_PROVIDER === 'sns' ? awsSnsSender : consoleSender;
