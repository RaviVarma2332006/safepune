/**
 * SafePune — OtpInput
 * ======================
 * FILE: apps/web/components/forms/OtpInput.tsx
 *
 * A reusable, accessible 6-box OTP input. Extracted from the inline OTP
 * logic originally written inside app/login/page.tsx's OtpStep component,
 * so it can be reused anywhere SafePune needs OTP entry — e.g. a future
 * "verify new phone number" flow in account settings, or 2FA re-auth
 * before sensitive actions.
 *
 * BEHAVIOUR:
 *   - Each digit is a separate <input> with maxLength=2 (not 1) — this is
 *     a deliberate trick: typing a new digit when a box already has one
 *     replaces it (the onChange handler always takes the last character),
 *     which feels more natural than maxLength=1's "reject the keystroke"
 *     behaviour on some mobile keyboards.
 *   - Auto-advances focus to the next box on digit entry.
 *   - Backspace on an empty box moves focus to and clears the previous box.
 *   - Arrow Left/Right move focus without altering values.
 *   - Pasting a 6-digit string anywhere in the group fills all boxes at once.
 *   - Calls onComplete automatically when all boxes are filled — the parent
 *     does not need to watch the value array itself.
 *   - Fully controlled: the parent owns the value as a string, this
 *     component derives the per-box digits from it.
 *   - inputMode="numeric" + pattern="\d*" triggers the numeric keypad on
 *     mobile without using type="number" (which adds spinner UI and allows
 *     scientific notation input like "1e5").
 *
 * USAGE:
 *   const [otp, setOtp] = useState('');
 *
 *   <OtpInput
 *     value={otp}
 *     onChange={setOtp}
 *     onComplete={(code) => submitOtp(code)}
 *     disabled={isSubmitting}
 *     error={errorMessage}
 *   />
 */

'use client';

import {
  useRef,
  useEffect,
  useCallback,
  type KeyboardEvent,
  type ChangeEvent,
  type ClipboardEvent,
} from 'react';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — PROPS
// ─────────────────────────────────────────────────────────────────────────────

interface OtpInputProps {
  /** Current OTP value as a single string, e.g. "482" while mid-entry. */
  value:        string;
  /** Called on every change with the full updated string. */
  onChange:     (value: string) => void;
  /** Called once with the complete code when all boxes are filled. */
  onComplete?:  (value: string) => void;
  /** Number of digit boxes. Default 6 (SafePune's OTP length). */
  length?:      number;
  /** Disables all boxes — e.g. while a verify request is in flight. */
  disabled?:    boolean;
  /** Shows boxes in an error state (red border) and an optional message. */
  error?:       string;
  /** Auto-focuses the first box on mount. */
  autoFocus?:   boolean;
  /** Accessible label for the box group. */
  ariaLabel?:   string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function OtpInput({
  value,
  onChange,
  onComplete,
  length = 6,
  disabled = false,
  error,
  autoFocus = true,
  ariaLabel = 'Enter the verification code',
}: OtpInputProps) {
  const inputRefs    = useRef<Array<HTMLInputElement | null>>(Array(length).fill(null));
  const completedRef = useRef(false); // Prevents onComplete firing more than once per full value

  // Derive the per-box digit array from the controlled string value
  const digits = Array.from({ length }, (_, i) => value[i] ?? '');

  // ── Auto-focus first box on mount ─────────────────────────────────────────
  useEffect(() => {
    if (autoFocus) inputRefs.current[0]?.focus();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Fire onComplete exactly once when the value becomes fully filled ──────
  useEffect(() => {
    const isFull = value.length === length && !value.includes('');

    if (isFull && !completedRef.current) {
      completedRef.current = true;
      onComplete?.(value);
    }

    // Reset the guard once the value is no longer full (e.g. user is
    // editing again after a failed attempt cleared the boxes)
    if (!isFull) {
      completedRef.current = false;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, length]);

  // ── Helper: replace the digit at a given index and notify parent ──────────
  const setDigitAt = useCallback((index: number, digit: string) => {
    const next = digits.slice();
    next[index] = digit;
    onChange(next.join(''));
  }, [digits, onChange]);

  // ── onChange — accepts only the last character typed ───────────────────────
  const handleChange = useCallback((index: number, e: ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.replace(/\D/g, '');
    if (!raw) {
      // Box was cleared (e.g. via select-all + delete)
      setDigitAt(index, '');
      return;
    }

    const digit = raw.slice(-1); // Take the most recently typed digit
    setDigitAt(index, digit);

    // Advance focus to the next box, if any
    if (index < length - 1) {
      inputRefs.current[index + 1]?.focus();
    }
  }, [length, setDigitAt]);

  // ── onKeyDown — backspace, arrow navigation ────────────────────────────────
  const handleKeyDown = useCallback((index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (digits[index] !== '') {
        // Clear the current box, stay focused here
        setDigitAt(index, '');
      } else if (index > 0) {
        // Current box already empty — move to previous and clear it too
        inputRefs.current[index - 1]?.focus();
        setDigitAt(index - 1, '');
      }
      return;
    }

    if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      inputRefs.current[index - 1]?.focus();
    }

    if (e.key === 'ArrowRight' && index < length - 1) {
      e.preventDefault();
      inputRefs.current[index + 1]?.focus();
    }

    // Delete key clears the box without moving focus
    if (e.key === 'Delete') {
      setDigitAt(index, '');
    }
  }, [digits, length, setDigitAt]);

  // ── onPaste — distribute a pasted multi-digit string across boxes ─────────
  const handlePaste = useCallback((e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, length);
    if (!pasted) return;

    onChange(pasted.padEnd(length, '').slice(0, length).replace(/ /g, ''));

    // Build the exact string (preserving any existing trailing digits beyond
    // what was pasted is not desired — paste replaces from index 0)
    const next = pasted.split('');
    onChange(next.join(''));

    // Focus the box just after the last pasted digit, or the last box
    const focusIdx = Math.min(pasted.length, length - 1);
    inputRefs.current[focusIdx]?.focus();
  }, [length, onChange]);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col gap-2">
      <div
        className="flex gap-2 justify-center"
        role="group"
        aria-label={ariaLabel}
        aria-invalid={!!error}
        aria-describedby={error ? 'otp-input-error' : undefined}
      >
        {digits.map((digit, i) => (
          <input
            key={i}
            ref={(el) => { inputRefs.current[i] = el; }}
            type="text"
            inputMode="numeric"
            pattern="\d*"
            maxLength={2}
            value={digit}
            disabled={disabled}
            autoComplete={i === 0 ? 'one-time-code' : 'off'}
            aria-label={`Digit ${i + 1} of ${length}`}
            onChange={(e) => handleChange(i, e)}
            onKeyDown={(e) => handleKeyDown(i, e)}
            onPaste={handlePaste}
            onFocus={(e) => e.target.select()}
            className={[
              'w-11 h-14 rounded-xl text-center text-xl font-mono font-semibold',
              'bg-[#161B25] border transition-all duration-150 outline-none',
              'focus:ring-1',
              error
                ? 'border-red-500/60 text-red-300 focus:border-red-500 focus:ring-red-500/30'
                : digit
                ? 'border-violet-500/60 text-violet-300 focus:border-violet-500 focus:ring-violet-500/30'
                : 'border-white/10 text-gray-300 focus:border-violet-500 focus:ring-violet-500/30',
              disabled ? 'opacity-50 cursor-not-allowed' : '',
            ].join(' ')}
          />
        ))}
      </div>

      {error && (
        <p
          id="otp-input-error"
          role="alert"
          aria-live="assertive"
          className="text-xs text-center text-red-400 leading-snug"
        >
          {error}
        </p>
      )}
    </div>
  );
}
ENDTSX
echo "OtpInput done — $(wc -l < "/mnt/user-data/outputs/safepune-nextjs/components/forms/OtpInput.tsx") lines"