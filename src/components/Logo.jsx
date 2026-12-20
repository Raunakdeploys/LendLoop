import React from 'react';

export function LoopLogo({ size = 28, dark = false }) {
  const bg = dark ? '#FFFFFF' : '#171717';
  const stroke = dark ? '#171717' : '#FFFFFF';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="32" height="32" rx="8" fill={bg} />
      <path
        d="M9.5 16a6.5 6.5 0 0 1 11.1-4.6M22.5 16a6.5 6.5 0 0 1-11.1 4.6"
        stroke={stroke}
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M21 8v4h-4M11 24v-4h4"
        stroke={stroke}
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
