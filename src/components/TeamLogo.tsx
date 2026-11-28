"use client";

import React, { useState } from "react";

interface LogoBadgeProps {
  /** Display name used for alt text and the initials fallback. */
  name: string;
  /** Remote logo URL (e.g. media.api-sports.io). Null/undefined renders the fallback. */
  logoUrl?: string | null;
  /** Diameter in px. Default 32. */
  size?: number;
  className?: string;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Circular crest badge shared across the app.
 * Renders a lazy-loaded <img> with a no-referrer policy; falls back to a
 * styled initials tile when the logo is missing or fails to load.
 */
export function TeamLogo({ name, logoUrl, size = 32, className = "" }: LogoBadgeProps) {
  const [failed, setFailed] = useState(false);
  const showImg = Boolean(logoUrl) && !failed;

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
          style={{ width: size * 0.7, height: size * 0.7 }}
          onError={() => setFailed(true)}
        />
      ) : (
        <span
          className="font-bold text-[#1B2A4A] font-display"
          style={{ fontSize: Math.max(9, size * 0.35) }}
        >
          {initials(name)}
        </span>
      )}
    </div>
  );
}
