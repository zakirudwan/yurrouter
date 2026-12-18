"use client";

import { cn } from "@/shared/utils/cn";

export default function Toggle({
  checked = false,
  onChange,
  label,
  description,
  disabled = false,
  size = "md",
  className,
  ariaLabel,
  // Prop lama `aria-label` (kebab) tetap diterima sebagai alias
  // ariaLabel supaya pemanggil lama tidak kehilangan label aksesibel.
  "aria-label": ariaLabelAttr,
}) {
  const sizes = {
    sm: { track: "w-8 h-4", thumb: "size-3", translate: "translate-x-4" },
    md: { track: "w-11 h-6", thumb: "size-5", translate: "translate-x-5" },
    lg: { track: "w-14 h-7", thumb: "size-6", translate: "translate-x-7" },
  };

  const handleClick = () => {
    if (!disabled && onChange) onChange(!checked);
  };

  return (
    <div
      className={cn(
        // Hit-area baris minimal 44px (target sentuh HP).
        "flex min-h-[44px] items-center gap-3",
        disabled && "opacity-50 cursor-not-allowed",
        className
      )}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel || ariaLabelAttr || label || undefined}
        disabled={disabled}
        onClick={handleClick}
        className={cn(
          "relative inline-flex shrink-0 cursor-pointer rounded-full",
          // Perluas area sentuh ke >=44px tanpa mengubah tampilan
          // track: sm track 32x16 -> inset 6/14 = 44x44; md 44x24
          // -> inset-y 10 = 44 tinggi; lg 56x28 -> 48 tinggi.
          size === "sm"
            ? "before:absolute before:-inset-x-[6px] before:-inset-y-[14px] before:content-['']"
            : "before:absolute before:inset-x-0 before:-inset-y-[10px] before:content-['']",
          "transition-colors duration-200 ease-in-out",
          "focus:outline-none focus:ring-2 focus:ring-brand-500/30",
          checked ? "bg-brand-500" : "bg-surface-3",
          sizes[size].track,
          disabled && "cursor-not-allowed"
        )}
      >
        <span
          className={cn(
            "pointer-events-none inline-block rounded-full bg-white shadow-sm",
            "transform transition duration-200 ease-in-out",
            checked ? sizes[size].translate : "translate-x-0.5",
            sizes[size].thumb,
            "mt-0.5"
          )}
        />
      </button>
      {(label || description) && (
        // Label terlihat ikut clickable (bukan hanya switch-nya).
        <div
          className={cn("flex flex-col py-2", !disabled && "cursor-pointer")}
          onClick={handleClick}
        >
          {label && (
            <span className="text-sm font-medium text-text-main">{label}</span>
          )}
          {description && (
            <span className="text-xs text-text-muted">{description}</span>
          )}
        </div>
      )}
    </div>
  );
}
