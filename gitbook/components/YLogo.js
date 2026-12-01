// YurRouter Y mark (blue #2F6BFF) — same shape as the app logo.
export default function YLogo({ className = "h-7 w-7" }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <path d="M15 15 L32 33" stroke="#2F6BFF" strokeWidth="7" strokeLinecap="round" />
      <path d="M49 15 L32 33" stroke="#2F6BFF" strokeWidth="7" strokeLinecap="round" />
      <path d="M32 33 L32 49" stroke="#2F6BFF" strokeWidth="7" strokeLinecap="round" />
      <circle cx="15" cy="15" r="6" fill="#2F6BFF" />
      <circle cx="49" cy="15" r="6" fill="#2F6BFF" />
      <circle cx="32" cy="49" r="6" fill="#2F6BFF" />
      <circle cx="32" cy="33" r="4.6" fill="#2F6BFF" />
    </svg>
  );
}
