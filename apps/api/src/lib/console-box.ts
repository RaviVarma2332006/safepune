/**
 * SafePune — bright boxed message for the console SMS and email providers
 * ========================================================================
 * Development only: env.ts refuses both console providers in production.
 * A one-time code gets the banner ">>> OTP CODE <<<" and a line of its own.
 *
 * The whole box goes out in ONE console.log call, so no other log line of this
 * process can land inside it. Every line carries its own colour codes because
 * turbo puts a prefix in front of each line. NO_COLOR=1 turns colours off.
 */

const YELLOW = '\x1b[1;30;103m';   // bold black on bright yellow: one-time codes
const CYAN   = '\x1b[1;30;106m';   // bold black on bright cyan: other messages
const RESET  = '\x1b[0m';

const MAX_TEXT = 64;

export interface ConsoleMessage {
  /** e.g. "SMS (SMS_PROVIDER=console, not actually sent)" */
  title:  string;
  /** Header lines, e.g. "To:   +9199…" */
  fields: string[];
  text:   string;
}

function wrap(text: string): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let current = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (current && current.length + 1 + word.length > MAX_TEXT) {
        lines.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    lines.push(current);
  }
  return lines;
}

/** The code in an OTP message. The wording is matched so that the coordinates in an SOS message never count. */
function otpIn(text: string): string | null {
  return /(?:verification|SafePune) code is (\d{6})\b/.exec(text)?.[1] ?? null;
}

export function formatConsoleBox({ title, fields, text }: ConsoleMessage, color = !process.env.NO_COLOR): string {
  const otp    = otpIn(text);
  const banner = otp ? ['>>> OTP CODE <<<', otp.split('').join(' ')] : ['>>> MESSAGE <<<'];
  const body   = [title, ...fields, '', ...wrap(text)];

  const width  = Math.max(...banner.map((l) => l.length), ...body.map((l) => l.length));
  const centre = (l: string) => ' '.repeat(Math.floor((width - l.length) / 2)) + l;
  const bar    = '═'.repeat(width + 2);
  const lines  = [
    `╔${bar}╗`,
    ...banner.map((l) => `║ ${centre(l).padEnd(width)} ║`),
    `╠${bar}╣`,
    ...body.map((l) => `║ ${l.padEnd(width)} ║`),
    `╚${bar}╝`,
  ];
  if (!color) return lines.join('\n');
  const paint = otp ? YELLOW : CYAN;
  return lines.map((l) => `${paint}${l}${RESET}`).join('\n');
}

export function printConsoleBox(message: ConsoleMessage): void {
  // Plain stdout on purpose: the box must stay readable, not be JSON-encoded
  // by the structured logger.
  console.log(`\n${formatConsoleBox(message)}\n`);
}
