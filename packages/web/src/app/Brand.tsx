import lockup from '../assets/logo-lockup.svg';

/** The "Layers" lockup: a barrel of stacked print layers with the name beside it. */
export function Brand({ height }: { height: number }) {
  // The lockup is 375 × 64; the width follows from the height.
  return (
    <img
      src={lockup}
      alt="plastic-barrel"
      height={height}
      width={Math.round((height * 375) / 64)}
      className="block"
    />
  );
}
