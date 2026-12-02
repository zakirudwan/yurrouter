"use client";

import PropTypes from "prop-types";
import Card from "@/shared/components/Card";

const fmt = (n) => new Intl.NumberFormat().format(n || 0);
const fmtCost = (n) => `$${(n || 0).toFixed(2)}`;

// Item 11 — mode Grid 2x2 gaya KeiRouter: 4 kartu ringkasan yang benar-benar
// 2 kolom di HP (grid-cols-2 sejak layar terkecil, bukan lg: saja).
// Default di bawah tidak berubah sama sekali.
const GRID_CARDS = [
  {
    label: "Total request",
    icon: "bolt",
    chip: "bg-sweet-peach-soft",
    value: (s) => fmt(s.totalRequests),
    sub: () => null,
  },
  {
    label: "Token masuk",
    icon: "arrow_downward",
    chip: "bg-sweet-mint-soft",
    value: (s) => fmt(s.totalPromptTokens),
    sub: (s) => (s.totalCachedTokens ? `termasuk ${fmt(s.totalCachedTokens)} cached` : null),
  },
  {
    label: "Token keluar",
    icon: "arrow_upward",
    chip: "bg-sweet-lavender-soft",
    value: (s) => fmt(s.totalCompletionTokens),
    sub: () => null,
  },
  {
    label: "Estimasi biaya upstream",
    icon: "payments",
    chip: "bg-sweet-butter-soft",
    value: (s) => `~${fmtCost(s.totalCost)}`,
    sub: () => "estimasi, bukan tagihan",
  },
];

function GridCards({ stats }) {
  return (
    <div className="grid min-w-0 grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
      {GRID_CARDS.map((c) => {
        const sub = c.sub(stats);
        return (
          <Card
            key={c.label}
            padding="none"
            className="flex min-w-0 flex-col gap-1.5 px-3 py-3 transition-all duration-300 sm:px-4 sm:py-4"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] ${c.chip}`}>
                <span className="material-symbols-outlined text-[16px] text-text-main">{c.icon}</span>
              </span>
              <span className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-wide text-text-muted sm:text-xs">
                {c.label}
              </span>
            </span>
            <span className="w-full truncate text-xl font-bold leading-tight text-text-main sm:text-2xl" title={c.value(stats)}>
              {c.value(stats)}
            </span>
            {sub && <span className="truncate text-[11px] text-text-muted">{sub}</span>}
          </Card>
        );
      })}
    </div>
  );
}

export default function OverviewCards({ stats, variant = "default" }) {
  if (variant === "grid") return <GridCards stats={stats} />;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 sm:gap-4">
      <Card className="flex min-w-0 flex-col items-center text-center gap-1 px-3 py-3 sm:px-4">
        <span className="text-text-muted text-xs uppercase font-semibold sm:text-sm">Total Requests</span>
        <span className="w-full truncate text-lg font-bold xl:text-xl" title={fmt(stats.totalRequests)}>{fmt(stats.totalRequests)}</span>
      </Card>
      <Card className="flex min-w-0 flex-col items-center text-center gap-1 px-3 py-3 sm:px-4">
        <span className="text-text-muted text-xs uppercase font-semibold sm:text-sm">Total Input Tokens</span>
        <span className="w-full truncate text-lg font-bold text-primary xl:text-xl" title={fmt(stats.totalPromptTokens)}>{fmt(stats.totalPromptTokens)}</span>
      </Card>
      <Card className="flex min-w-0 flex-col items-center text-center gap-1 px-3 py-3 sm:px-4">
        <span className="text-text-muted text-xs uppercase font-semibold sm:text-sm">Cached Tokens</span>
        <span className="w-full truncate text-lg font-bold text-info xl:text-xl" title={fmt(stats.totalCachedTokens)}>{fmt(stats.totalCachedTokens)}</span>
      </Card>
      <Card className="flex min-w-0 flex-col items-center text-center gap-1 px-3 py-3 sm:px-4">
        <span className="text-text-muted text-xs uppercase font-semibold sm:text-sm">Output Tokens</span>
        <span className="w-full truncate text-lg font-bold text-success xl:text-xl" title={fmt(stats.totalCompletionTokens)}>{fmt(stats.totalCompletionTokens)}</span>
      </Card>
      <Card className="flex min-w-0 flex-col items-center text-center gap-1 px-3 py-3 sm:px-4">
        <span className="text-text-muted text-xs uppercase font-semibold sm:text-sm">Est. Cost</span>
        <span className="w-full truncate text-lg font-bold text-warning xl:text-xl" title={`~${fmtCost(stats.totalCost)}`}>~{fmtCost(stats.totalCost)}</span>
        <span className="text-[10px] text-text-muted">Estimated, not actual billing</span>
      </Card>
    </div>
  );
}

OverviewCards.propTypes = {
  stats: PropTypes.object.isRequired,
  variant: PropTypes.oneOf(["default", "grid"]),
};
