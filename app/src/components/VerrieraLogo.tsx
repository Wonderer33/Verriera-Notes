import React from 'react';

interface VerrieraLogoProps {
  size?: number;
  className?: string;
}

/** Gold V with a suspended faceted diamond. */
export const VerrieraLogo: React.FC<VerrieraLogoProps> = ({ size = 26, className }) => {
  const uid = React.useId().replace(/[^a-zA-Z0-9]/g, '');
  const wingL = `vn_wl_${uid}`;
  const wingR = `vn_wr_${uid}`;
  const gem = `vn_gm_${uid}`;
  const ray = `vn_ry_${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={wingL} x1="12" y1="8" x2="28" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f3e6ca" />
          <stop offset="52%" stopColor="#e5a94c" />
          <stop offset="100%" stopColor="#9c6417" />
        </linearGradient>
        <linearGradient id={wingR} x1="52" y1="8" x2="36" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fae8be" />
          <stop offset="48%" stopColor="#d9942d" />
          <stop offset="100%" stopColor="#7a4c10" />
        </linearGradient>
        <linearGradient id={gem} x1="32" y1="9" x2="32" y2="37" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fff0c8" />
          <stop offset="55%" stopColor="#f0b654" />
          <stop offset="100%" stopColor="#be7819" />
        </linearGradient>
        <linearGradient id={ray} x1="32" y1="57" x2="32" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffe8ad" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#e5a94c" stopOpacity="0.02" />
        </linearGradient>
      </defs>

      <polygon points="29,56 35,56 41,30 23,30" fill={`url(#${ray})`} />

      <polygon points="6,8 22,56 29,56 17,8" fill={`url(#${wingL})`} />

      <polygon points="58,8 42,56 35,56 47,8" fill={`url(#${wingR})`} />

      <polygon points="32,37 42.5,23 32,9 21.5,23" fill={`url(#${gem})`} />

      <polygon points="32,37 32,9 21.5,23" fill="#fff6de" fillOpacity="0.22" />
      <polygon points="32,37 42.5,23 32,9" fill="#4f2e05" fillOpacity="0.16" />

      <polygon points="32,28 36,23 32,18 28,23" fill="#0d1017" fillOpacity="0.72" />
    </svg>
  );
};
