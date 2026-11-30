import { useId } from 'react';

/*
 * nookdoor mark: house and tower joined as one block, a road behind them, a tree and a sprout.
 * `light` is the reversed version for dark backgrounds. `simple` drops the windows and road
 * markings for small sizes.
 */
export function LogoMark({ light = false, simple = false, size = 40, className = '' }) {
  const id = useId().replace(/:/g, '');
  const top = light ? '#ffffff' : '#2B5BD7';
  const bottom = light ? '#A9BDF2' : '#0B1E4F';
  return (
    <svg className={`logo-mark ${className}`} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={top} />
          <stop offset="1" stopColor={bottom} />
        </linearGradient>
      </defs>
      <path d="M1 50 63 37v6L1 57z" fill="#94A3B8" />
      {!simple && <path d="M4 53.2 60 41.4" stroke="#fff" strokeWidth="1.1" strokeDasharray="3 3" />}
      <path d="M7 58V37.5L18.5 26l9.5 8V14h16v44z" fill={`url(#g${id})`} />
      {!simple && (
        <g fill="#F0A93B">
          {[17.5, 22, 26.5, 31, 35.5].map((y) => [31, 35.6, 40.2].map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="2.8" height="2.8" />))}
          <rect x="10.5" y="41" width="3.4" height="3.4" />
        </g>
      )}
      <rect x="16.5" y="47" width="3" height="11" fill="#F0A93B" />
      <rect x="19.5" y="46" width="3.6" height="12" fill="#E63946" />
      <path d="M36 14V6.5" stroke="#2FA36B" strokeWidth="2" />
      <path d="M36 9.5C32 9.6 29.6 7 29.4 4c3.4 0 6.4 2.2 6.6 5.5zM36 8.5c.6-3.2 3.3-5.3 6.8-5.2-.3 3-2.8 5.4-6.8 5.2z" fill="#2FA36B" />
      <rect x="51" y="45" width="2.6" height="13" fill="#8B5A2B" />
      <circle cx="52.3" cy="44" r="6.2" fill={light ? '#3DBB7B' : '#2FA36B'} />
    </svg>
  );
}

/** Mark plus "nookdoor." wordmark. */
export default function Logo({ light = false, size = 40, className = '' }) {
  return (
    <span className={`logo${light ? ' logo--light' : ''} ${className}`}>
      <LogoMark light={light} size={size} />
      <span className="logo__word">
        <b>nook</b>door<i aria-hidden="true" />
      </span>
    </span>
  );
}
