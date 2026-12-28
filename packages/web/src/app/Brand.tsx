import { useId } from 'react';
import { useAnimations, useFarmPrinting } from './motion.ts';

/**
 * When the logo animates (kiosk spec section 11): `loop` on the sign-in page, `printing` in the
 * sidebar, where it plays only while a printer prints, and `never` for the still logo.
 */
export type BrandAnimation = 'never' | 'loop' | 'printing';

/**
 * The "Layers" lockup: a barrel of stacked print layers with the name beside it. It is drawn inline
 * so its top layer can print and the nozzle can ride it (`docs/design/kiosk/logo-animation.html`).
 * Its still frame is the logo as drawn, without the nozzle.
 */
export function Brand({ height, animate = 'never' }: { height: number; animate?: BrandAnimation }) {
  const animations = useAnimations();
  const printing = useFarmPrinting(animate === 'printing');
  const running = animations && (animate === 'loop' || (animate === 'printing' && printing));
  const clipId = useId();
  // The lockup is 375 × 64; the width follows from the height.
  return (
    <svg
      viewBox="0 0 375 64"
      width={Math.round((height * 375) / 64)}
      height={height}
      role="img"
      aria-label="Plastic Barrel"
      data-animate={animate}
      className={running ? 'block is-running' : 'block'}
    >
      <title>Plastic Barrel</title>
      {/* The top layer prints: it grows from a dot to a full layer, and the nozzle rides its end. It
          grows by sliding out of a clip the size of the full layer, so no frame needs a layout. */}
      <clipPath id={clipId}>
        <rect x="18" y="8" width="28" height="7" rx="3.5" />
      </clipPath>
      <g className="logo-print" clipPath={`url(#${clipId})`}>
        <rect
          className="logo-layer"
          x="18"
          y="8"
          width={running ? 28 : 17.4}
          height="7"
          rx="3.5"
          fill="#ECE9E2"
        />
      </g>
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: the nozzle is decoration and cannot take focus */}
      <g className="logo-nozzle" aria-hidden="true">
        <path d="M20 0 h6 l-3 5 z" fill="#E6C381" />
      </g>
      <rect x="13.0" y="18.5" width="38" height="7" rx="3.5" fill="#D9B064" />
      <rect x="11.0" y="29" width="42" height="7" rx="3.5" fill="#D9B064" />
      <rect x="13.0" y="39.5" width="38" height="7" rx="3.5" fill="#D9B064" />
      <rect x="17.0" y="50" width="30" height="7" rx="3.5" fill="#D9B064" />
      <g transform="translate(82 0.50) scale(2.1)">
        <path
          d="M 0 25 V 15 A 5 5 0 1 1 10 15 A 5 5 0 1 1 0 15 M 13.6 4 V 20 M 27.2 10 V 20 M 27.2 15 A 5 5 0 1 1 17.2 15 A 5 5 0 1 1 27.2 15 M 39 11.8 C 38.2 10.6 36.8 10 35.1 10 C 32.8 10 31.2 11.1 31.2 12.7 C 31.2 16.4 39.2 13.9 39.2 17.4 C 39.2 19 37.6 20 35.1 20 C 33.2 20 31.8 19.3 31 18.1 M 44.8 5.5 V 16.5 Q 44.8 20 48.3 20 H 48.8 M 42.8 10 H 48.8 M 52.4 10.5 V 20 M 64.9 11.9 A 5 5 0 1 0 64.9 18.1 M 77.4 4 V 15 A 5 5 0 1 1 87.4 15 A 5 5 0 1 1 77.4 15 V 20 M 101 10 V 20 M 101 15 A 5 5 0 1 1 91 15 A 5 5 0 1 1 101 15 M 104.6 20 V 10 M 104.6 15.5 C 104.6 12 106.8 10 110.1 10 H 110.8 M 114.4 20 V 10 M 114.4 15.5 C 114.4 12 116.6 10 119.9 10 H 120.6 M 124.5 15 H 134.2 A 5 5 0 1 0 133.1 18.1 M 137.8 4 V 20"
          fill="none"
          stroke="#ECE9E2"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 68.8 15 H 73.8"
          fill="none"
          stroke="#D9B064"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <circle cx="52.40" cy="6.3" r="1.5" fill="#ECE9E2" />
      </g>
    </svg>
  );
}
