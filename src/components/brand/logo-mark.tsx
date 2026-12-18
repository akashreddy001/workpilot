import { useId } from "react";

/**
 * The WorkPilot logo: a deep-blue rounded square, a white W and a cyan arrow.
 * Under 40px it draws the heavier small-size cut (same as the browser tab
 * icon) so the W and arrow stay readable.
 */
export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  const id = useId();
  const bg = `${id}-bg`, sheen = `${id}-sheen`, arrow = `${id}-arrow`;
  const small = size < 40;
  return (
    <svg
      aria-hidden
      focusable="false"
      viewBox="0 0 840 840"
      width={size}
      height={size}
      className={className}
      style={{ flex: "none", display: "block" }}
    >
      <defs>
        <linearGradient id={bg} x1="0.12" y1="0" x2="0.88" y2="1">
          <stop offset="0" stopColor="#0A8FFF" />
          <stop offset={small ? 0.45 : 0.42} stopColor="#0057DB" />
          {small ? null : <stop offset="0.78" stopColor="#0634A8" />}
          <stop offset="1" stopColor={small ? "#05288F" : "#021A6B"} />
        </linearGradient>
        <radialGradient id={sheen} cx="0.22" cy="0.08" r="0.75">
          <stop offset="0" stopColor="#fff" stopOpacity="0.16" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={arrow} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4FD6FF" />
          <stop offset="1" stopColor="#00A2FF" />
        </linearGradient>
      </defs>
      <rect width="840" height="840" rx={small ? 180 : 196} fill={`url(#${bg})`} />
      {small ? null : <rect width="840" height="840" rx="196" fill={`url(#${sheen})`} />}
      {small ? (
        <>
          <polyline points="150,380 272,600 395,380 520,600 640,345" fill="none" stroke="#fff" strokeWidth="128" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M582 238 L760 160 Q776 153 773 170 L746 336 Q742 352 728 343 L582 252 Q570 245 582 238 Z" fill="#3CD0FF" />
        </>
      ) : (
        <>
          <polyline points="198,358 300,548 403,358 508,548 606,335" fill="none" stroke="#fff" strokeWidth="92" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M558 262 L708 196 Q720 191 718 204 L695 344 Q692 357 681 350 L558 274 Q549 268 558 262 Z" fill={`url(#${arrow})`} />
        </>
      )}
    </svg>
  );
}
