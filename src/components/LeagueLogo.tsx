"use client";

import React, { useState } from "react";

interface LeagueLogoProps {
  /** League/competition name — used for alt text and fallback. */
  name: string;
  /** Remote logo URL (e.g. media.api-sports.io). Null/undefined renders the fallback. */
  logoUrl?: string | null;
  /** Diameter in px. Default 40. */
  size?: number;
  className?: string;
}

/**
 * Circular competition badge. Same contract as TeamLogo but falls back to a
 * trophy glyph instead of initials.
 */
export function LeagueLogo({ name, logoUrl, size = 40, className = "" }: LeagueLogoProps) {
  const [failed, setFailed] = useState(false);
  const showImg = Boolean(logoUrl) && !failed;
  const iconSize = Math.max(12, size * 0.45);

  return (
    <div
      className={`rounded-full bg-gray-50 flex items-center justify-center flex-none overflow-hidden border border-gray-100 ${className}`}
      style={{ width: size, height: size }}
      title={name}
    >
      {showImg ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={logoUrl as string}
          alt={name}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="object-contain"
          style={{ width: size * 0.75, height: size * 0.75 }}
          onError={() => setFailed(true)}
        />
      ) : (
        <i
          className="ri-trophy-line text-gray-300"
          style={{ fontSize: iconSize }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}
