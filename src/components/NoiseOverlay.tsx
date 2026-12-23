export function NoiseOverlay() {
  return (
    <svg className="veil-noise" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
      <filter id="veil-static-grain">
        <feTurbulence
          type="fractalNoise"
          baseFrequency="0.85"
          numOctaves="2"
          stitchTiles="stitch"
        />
        <feColorMatrix type="saturate" values="0" />
      </filter>
      <rect width="100%" height="100%" filter="url(#veil-static-grain)" />
    </svg>
  );
}
