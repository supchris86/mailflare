"use client";

// Post's home-page logo: the envelope icon over a big "Post" wordmark in four colors, like Google's. On holidays it
// dresses up, like a Google Doodle: a bow on the "o" at Christmas, a pumpkin at Halloween, hearts on Valentine's Day…
// The same art is in the web app's home page (worker/home.html), so both look alike.

import { PostMark } from "@/components/post-mark";

export type Holiday = "christmas" | "newyear" | "valentine" | "stpatrick" | "july4" | "halloween" | "thanksgiving" | null;

const DEFAULT = ["#4285F4", "#EA4335", "#FBBC05", "#34A853"];
const COLORS: Record<Exclude<Holiday, null>, string[]> = {
  christmas: ["#1E8E3E", "#D93025", "#1E8E3E", "#D93025"],
  newyear: ["#B8860B", "#4285F4", "#B8860B", "#9334E6"],
  valentine: ["#D93025", "#E91E63", "#D93025", "#E91E63"],
  stpatrick: ["#1E8E3E", "#34A853", "#0B8043", "#34A853"],
  july4: ["#D93025", "#4285F4", "#D93025", "#1A47B8"],
  halloween: ["#F57C00", "#7B1FA2", "#F57C00", "#2E7D32"],
  thanksgiving: ["#B45309", "#D97706", "#92400E", "#CA8A04"],
};
const NAMES: Record<Exclude<Holiday, null>, string> = {
  christmas: "Merry Christmas", newyear: "Happy New Year", valentine: "Happy Valentine's Day", stpatrick: "Happy St. Patrick's Day",
  july4: "Happy Fourth of July", halloween: "Happy Halloween", thanksgiving: "Happy Thanksgiving",
};

/** Today's holiday, if any (US calendar, as the person's own clock has it). */
export function holidayOf(d = new Date()): Holiday {
  const m = d.getMonth() + 1, day = d.getDate();
  if (m === 12 && day >= 1 && day <= 26) return "christmas";
  if ((m === 12 && day === 31) || (m === 1 && day <= 2)) return "newyear";
  if (m === 2 && day >= 12 && day <= 14) return "valentine";
  if (m === 3 && day === 17) return "stpatrick";
  if (m === 7 && day >= 3 && day <= 4) return "july4";
  if (m === 10 && day >= 24) return "halloween";
  if (m === 11) {
    const first = new Date(d.getFullYear(), 10, 1).getDay();
    const thanksgiving = 1 + ((4 - first + 7) % 7) + 21;
    if (day >= thanksgiving - 2 && day <= thanksgiving) return "thanksgiving";
  }
  return null;
}

export const holidayName = (h: Holiday) => (h ? NAMES[h] : "");

function Bow() {
  return (
    <svg viewBox="0 0 120 100" className="pointer-events-none absolute -top-[0.42em] left-1/2 h-[0.62em] w-[0.75em] -translate-x-1/2 drop-shadow" aria-hidden>
      <path d="M60 42 C38 8 8 10 10 34 C12 52 40 52 60 44Z" fill="#D93025" />
      <path d="M60 42 C82 8 112 10 110 34 C108 52 80 52 60 44Z" fill="#D93025" />
      <path d="M60 44 L42 96 L52 90 L58 98 L62 46Z" fill="#B3261E" />
      <path d="M60 44 L78 96 L68 90 L62 98 L58 46Z" fill="#C5221F" />
      <ellipse cx="60" cy="43" rx="11" ry="9" fill="#EA4335" />
      <path d="M22 30 C30 22 44 24 52 36" stroke="#F28B82" strokeWidth="3" fill="none" strokeLinecap="round" opacity=".7" />
    </svg>
  );
}
function Holly({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 60 40" className={className} aria-hidden>
      <path d="M30 22 C18 4 2 10 4 18 C10 16 12 22 8 26 C16 30 24 26 30 22Z" fill="#1E8E3E" />
      <path d="M30 22 C42 4 58 10 56 18 C50 16 48 22 52 26 C44 30 36 26 30 22Z" fill="#188038" />
      <circle cx="26" cy="24" r="5" fill="#D93025" /><circle cx="34" cy="25" r="5" fill="#EA4335" /><circle cx="30" cy="18" r="5" fill="#C5221F" />
    </svg>
  );
}
function Pumpkin() {
  return (
    <svg viewBox="0 0 100 90" className="pointer-events-none absolute top-[0.18em] left-1/2 h-[0.62em] w-[0.7em] -translate-x-1/2" aria-hidden>
      <path d="M50 14 C54 4 60 2 64 4 C58 6 56 10 55 16Z" fill="#2E7D32" />
      <ellipse cx="30" cy="54" rx="22" ry="30" fill="#EF6C00" /><ellipse cx="70" cy="54" rx="22" ry="30" fill="#EF6C00" />
      <ellipse cx="50" cy="54" rx="22" ry="32" fill="#FB8C00" />
      <path d="M36 46 L44 40 L44 50Z M64 46 L56 40 L56 50Z" fill="#3E2723" />
      <path d="M34 62 Q50 76 66 62 L60 64 L56 60 L50 66 L44 60 L40 64Z" fill="#3E2723" />
    </svg>
  );
}
function Heart({ className, color = "#E91E63" }: { className?: string; color?: string }) {
  return <svg viewBox="0 0 24 22" className={className} aria-hidden><path d="M12 21 C-6 9 4 -4 12 5 C20 -4 30 9 12 21Z" fill={color} /></svg>;
}
function Clover({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 44" className={className} aria-hidden>
      <circle cx="20" cy="11" r="9" fill="#34A853" /><circle cx="10" cy="21" r="9" fill="#1E8E3E" /><circle cx="30" cy="21" r="9" fill="#1E8E3E" />
      <path d="M20 22 Q22 34 28 42" stroke="#188038" strokeWidth="3" fill="none" />
    </svg>
  );
}
function Star({ className, color }: { className?: string; color: string }) {
  return <svg viewBox="0 0 24 24" className={className} aria-hidden><path d="M12 1.5l3.1 6.6 7.2.8-5.4 4.9 1.5 7.1L12 17.3 5.6 20.9l1.5-7.1L1.7 8.9l7.2-.8Z" fill={color} /></svg>;
}
function Leaf({ className, color }: { className?: string; color: string }) {
  return <svg viewBox="0 0 30 30" className={className} aria-hidden><path d="M15 2 C26 6 28 18 15 28 C2 18 4 6 15 2Z M15 6 L15 28" fill={color} stroke="#7C2D12" strokeWidth="1" /></svg>;
}
function Confetti() {
  const bits = [["#4285F4", "8%", "10%", 12], ["#EA4335", "22%", "0%", -20], ["#FBBC05", "78%", "6%", 30], ["#34A853", "92%", "18%", -10], ["#9334E6", "50%", "-8%", 45], ["#B8860B", "65%", "88%", 15], ["#EA4335", "12%", "86%", -35], ["#4285F4", "88%", "80%", 25]] as const;
  return (
    <>
      {bits.map(([c, x, y, r], i) => (
        <span key={i} className="pointer-events-none absolute h-[0.12em] w-[0.05em] rounded-sm" style={{ left: x, top: y, background: c, transform: `rotate(${r}deg)` }} aria-hidden />
      ))}
    </>
  );
}

export function PostLogo({ holiday, size = 104 }: { holiday: Holiday; size?: number }) {
  const colors = holiday ? COLORS[holiday] : DEFAULT;
  const letters = "Post".split("");
  return (
    <div className="flex select-none flex-col items-center" title={holidayName(holiday) || "Post"}>
      <div className="relative">
        <PostMark className="size-20 drop-shadow-md" />
        {holiday === "christmas" && <Holly className="absolute -right-6 -bottom-2 h-8 w-12" />}
      </div>
      <div className="relative mt-2 font-semibold leading-none tracking-[-0.04em]" style={{ fontSize: size, fontFamily: "'Google Sans', 'Product Sans', 'Segoe UI Variable Display', 'Segoe UI', system-ui, sans-serif" }} aria-label="Post">
        {holiday === "newyear" && <Confetti />}
        {letters.map((ch, i) => (
          <span key={i} className="relative inline-block" style={{ color: colors[i] }}>
            {ch}
            {i === 1 && holiday === "christmas" && <Bow />}
            {i === 1 && holiday === "halloween" && <Pumpkin />}
            {i === 1 && holiday === "valentine" && <Heart className="pointer-events-none absolute top-[0.32em] left-1/2 h-[0.3em] w-[0.32em] -translate-x-1/2" color="#fff" />}
            {i === 1 && holiday === "stpatrick" && <Clover className="pointer-events-none absolute top-[0.25em] left-1/2 h-[0.38em] w-[0.34em] -translate-x-1/2" />}
          </span>
        ))}
        {holiday === "valentine" && <><Heart className="absolute -top-[0.2em] -left-[0.3em] h-[0.22em] w-[0.24em] rotate-[-15deg]" /><Heart className="absolute -top-[0.1em] -right-[0.25em] h-[0.18em] w-[0.2em] rotate-[20deg]" color="#D93025" /></>}
        {holiday === "july4" && <><Star className="absolute -top-[0.25em] -left-[0.25em] h-[0.22em] w-[0.22em]" color="#1A47B8" /><Star className="absolute -top-[0.15em] -right-[0.2em] h-[0.18em] w-[0.18em]" color="#D93025" /><Star className="absolute -bottom-[0.05em] -right-[0.32em] h-[0.14em] w-[0.14em]" color="#4285F4" /></>}
        {holiday === "thanksgiving" && <><Leaf className="absolute -top-[0.22em] -left-[0.25em] h-[0.24em] w-[0.24em] rotate-[-30deg]" color="#D97706" /><Leaf className="absolute -bottom-[0.08em] -right-[0.3em] h-[0.22em] w-[0.22em] rotate-[40deg]" color="#B45309" /></>}
        {holiday === "stpatrick" && <Clover className="absolute -top-[0.2em] -right-[0.3em] h-[0.26em] w-[0.24em] rotate-12" />}
      </div>
    </div>
  );
}
