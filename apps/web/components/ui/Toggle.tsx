/**
 * SafePune — on/off switch. Use this for every switch in the app.
 * FILE: apps/web/components/ui/Toggle.tsx
 *
 * Geometry: track 44x24 px, knob 20x20 px, 2 px padding, so the knob travels
 * 44 - 20 - 2 * 2 = 20 px (translate-x-5). The knob needs its explicit `left`:
 * without one, a button centres it and the translate starts from the middle.
 *
 * It is a native <button>, so Space and Enter toggle it.
 */

interface ToggleProps {
  checked:     boolean;
  onChange:    (checked: boolean) => void;
  /** id of the visible text that names the switch. */
  labelledBy:  string;
  /** Shown next to the switch and announced on change: "Anonymous" → "Anonymous: on". */
  statusLabel: string;
}

export default function Toggle({ checked, onChange, labelledBy, statusLabel }: ToggleProps) {
  return (
    <div className="flex items-center gap-2.5 flex-shrink-0">
      <span className="text-xs text-gray-400 whitespace-nowrap" role="status" aria-live="polite">
        {`${statusLabel}: ${checked ? 'on' : 'off'}`}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelledBy}
        onClick={() => onChange(!checked)}
        className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0
          focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400
          focus-visible:ring-offset-2 focus-visible:ring-offset-[#0E1117]
          ${checked ? 'bg-violet-600' : 'bg-gray-600'}`}
      >
        <span
          className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow
            transition-transform duration-200
            ${checked ? 'translate-x-5' : 'translate-x-0'}`}
          aria-hidden="true"
        />
      </button>
    </div>
  );
}
