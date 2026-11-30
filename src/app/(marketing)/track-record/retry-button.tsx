"use client";

import { useRouter } from "next/navigation";

export function RetryButton() {
  const router = useRouter();
  return (
    <button
      onClick={() => router.refresh()}
      className="h-[40px] px-[20px] rounded-[10px] bg-[#1B2A4A] text-white text-[14px] font-semibold transition-all hover:bg-[#243B53] active:scale-[0.98]"
    >
      Try Again
    </button>
  );
}
