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

import { printConsoleBox } from '@/lib/console-box';
import { env } from '@/lib/env';

export interface SmsSender {
  sendSms(phoneE164: string, message: string): Promise<void>;
}

// ── console provider ─────────────────────────────────────────────────────────

const consoleSender: SmsSender = {
  async sendSms(phoneE164, message) {
    printConsoleBox({
      title:  'SMS (SMS_PROVIDER=console, not actually sent)',
      fields: [`To:   ${phoneE164}`, `Time: ${new Date().toISOString()}`],
      text:   message,
    });
  },
};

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
