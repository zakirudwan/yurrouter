"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/shared/utils/cn";

function collectOptions(children, out = []) {
  React.Children.forEach(children, (child) => {
    if (child === null || child === undefined || typeof child === "boolean") return;
    if (Array.isArray(child)) return collectOptions(child, out);
    if (!React.isValidElement(child)) return;
    if (child.type === React.Fragment) return collectOptions(child.props.children, out);
    if (child.type === "option") {
      out.push({
        value: child.props.value ?? "",
        label: child.props.children,
        description: child.props["data-description"],
        disabled: !!child.props.disabled,
      });
      return;
    }
    if (child.props?.children) collectOptions(child.props.children, out);
  });
  return out;
}

// Call sites pass the className they used on the native <select>:
// layout tokens belong on the wrapper, visual tokens on the button —
// otherwise the wrapper paints a second box around the button.
const LAYOUT_TOKEN = /^(?:(?:sm|md|lg|xl):)?(?:w-|min-w-|max-w-|h-|min-h-|max-h-|flex-|basis-|shrink|grow|self-|order-|col-|row-|m[trblxy]?-)/;
function splitClassName(className) {
  if (typeof className !== "string") return { layout: className, visual: null };
  const layout = [];
  const visual = [];
  for (const token of className.split(/\s+/).filter(Boolean)) {
    (LAYOUT_TOKEN.test(token) ? layout : visual).push(token);
  }
  return { layout: layout.join(" ") || null, visual: visual.join(" ") || null };
}

function splitLabel(label, description) {
  if (description) return { title: label, description };
  if (typeof label === "string") {
    const idx = label.indexOf(" — ");
    if (idx > 0) return { title: label.slice(0, idx), description: label.slice(idx + 3) };
  }
  return { title: label, description: null };
}

/**
 * Compact custom select: panel is bounded and scrolls internally, so
 * Android never opens a full-screen native picker for long option lists.
 * Accepts either `options` or <option> children (legacy call sites).
 */
export default function CompactSelect({
  options,
  children,
  value,
  defaultValue,
  onChange,
  placeholder = "Select an option",
  disabled = false,
  className,
  selectClassName,
  name,
  id,
  title,
  style,
  "aria-label": ariaLabel,
  ...props
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState(null);
  const buttonRef = useRef(null);
  const panelRef = useRef(null);
  const opts = useMemo(
    () => (Array.isArray(options) && options.length ? options : collectOptions(children)),
    [options, children]
  );
  const currentValue = value ?? defaultValue ?? "";
  const selected = opts.find((o) => String(o.value) === String(currentValue));
  const selectedParts = selected ? splitLabel(selected.label, selected.description) : null;

  const openPanel = () => {
    if (disabled) return;
    const r = buttonRef.current?.getBoundingClientRect();
    if (r) setRect(r);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    const onResize = () => setOpen(false);
    const onScroll = (e) => { if (!panelRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const choose = (option) => {
    if (option.disabled) return;
    setOpen(false);
    onChange?.({
      target: { value: option.value, name },
      currentTarget: { value: option.value, name },
    });
  };

  const panelWidth = rect ? Math.min(Math.max(rect.width, 240), window.innerWidth * 0.92) : 280;
  const panelLeft = rect ? Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8)) : 8;
  const spaceBelow = rect ? window.innerHeight - rect.bottom : 0;
  const openUp = rect && spaceBelow < 280 && rect.top > spaceBelow;

  const { layout, visual } = splitClassName(className);

  return (
    <span className={cn("relative inline-block min-w-0 max-w-full", layout)} style={style}>
      {name ? <input type="hidden" name={name} value={currentValue} /> : null}
      <button
        ref={buttonRef}
        type="button"
        id={id}
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openPanel())}
        className={cn(
          "flex h-full w-full min-w-0 items-center justify-between gap-2 rounded-[10px] border border-transparent bg-surface-2 px-3 py-2.5 text-left text-[16px] text-text-main transition-colors sm:text-sm",
          "focus:outline-none focus:ring-2 focus:ring-brand-500/30 disabled:cursor-not-allowed disabled:opacity-50",
          visual,
          selectClassName
        )}
        {...props}
      >
        <span className="min-w-0 flex-1 truncate">
          {selectedParts ? selectedParts.title : placeholder}
          {selectedParts?.description && (
            <span className="text-text-muted"> — {selectedParts.description}</span>
          )}
        </span>
        <span className="material-symbols-outlined shrink-0 text-[20px] text-text-muted">expand_more</span>
      </button>
      {open && rect && (
        <>
          <span className="fixed inset-0 z-[70]" onClick={() => setOpen(false)} aria-hidden="true" />
          <span
            ref={panelRef}
            role="listbox"
            className="fixed z-[71] block max-h-[min(22rem,70vh)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-1 shadow-2xl"
            style={{
              width: panelWidth,
              left: panelLeft,
              ...(openUp ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
            }}
          >
            {opts.length === 0 && (
              <span className="block px-3 py-2 text-sm text-text-muted">{placeholder}</span>
            )}
            {opts.map((option, index) => {
              const parts = splitLabel(option.label, option.description);
              const isSelected = String(option.value) === String(currentValue);
              return (
                <button
                  key={`${String(option.value)}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={option.disabled}
                  onClick={() => choose(option)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-lg px-3 py-2.5 text-left transition-colors",
                    isSelected ? "bg-brand-500/15 text-text-main" : "text-text-main hover:bg-surface-2",
                    option.disabled && "cursor-not-allowed opacity-45"
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{parts.title}</span>
                    {parts.description && (
                      <span className="mt-0.5 block text-xs leading-snug text-text-muted">{parts.description}</span>
                    )}
                  </span>
                  {isSelected && (
                    <span className="material-symbols-outlined shrink-0 text-[18px] text-brand-500">check</span>
                  )}
                </button>
              );
            })}
          </span>
        </>
      )}
    </span>
  );
}
