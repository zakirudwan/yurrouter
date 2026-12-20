"use client";

// Connection row adapted from OmniRoute's provider-detail
// ConnectionRow/ConnectionQuotaPanel (MIT License,
// Copyright (c) 2026 Cheaper Inference - Diego Souza;
// see LICENSE-OMNIROUTE). YurRouter data/actions preserved:
// priority reorder, cooldown, lastError, proxy pool dropdown,
// auto-ping, test/sync/quota, edit/delete/active toggle.

import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { getStatusVariant as getConnectionStatusVariant } from "@/shared/utils/connectionStatus";
import PropTypes from "prop-types";
import { Badge, Tooltip } from "@/shared/components";
import CooldownTimer from "./CooldownTimer";
import { connectionAllowlistSummary } from "@/shared/utils/enabledModelsEditor";

function maskEmail(value) {
  const text = String(value || "").trim();
  const match = text.match(/^([^@\s]+)@([^@\s]+)$/);
  if (!match) return text;
  const [, local, domain] = match;
  const dot = domain.lastIndexOf(".");
  const tld = dot > 0 ? domain.slice(dot + 1) : "";
  return `${local.slice(0, 3)}${"*".repeat(Math.max(4, local.length - 3))}@${"*".repeat(6)}${tld}`;
}

function relativeAgo(iso) {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "this minute";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function quotaRows(data) {
  const quotas = data?.quotas && typeof data.quotas === "object" ? data.quotas : null;
  if (!quotas) return [];
  return Object.entries(quotas)
    .filter(([, q]) => q && typeof q === "object")
    .map(([key, q]) => {
      const label = q.displayName || key;
      let usedPct = null;
      if (typeof q.remainingPercentage === "number") usedPct = 100 - q.remainingPercentage;
      else if (typeof q.used === "number" && typeof q.total === "number" && q.total > 0) {
        usedPct = (q.used / q.total) * 100;
      } else if (typeof q.used === "number") usedPct = q.used;
      const lower = `${key} ${label}`.toLowerCase();
      const isWindow = /week|7\s*d|session|5\s*h|month/.test(lower);
      const shortLabel = /week|7\s*d|_7d|seven/.test(lower)
        ? "7d"
        : /session|5\s*h|_5h/.test(lower)
          ? "5h"
          : /month/.test(lower)
            ? "Monthly"
            : label.length > 20
              ? `${label.slice(0, 19)}…`
              : label;
      return {
        key,
        label,
        shortLabel,
        isWindow,
        usedPct: usedPct === null ? null : Math.min(100, Math.max(0, Math.round(usedPct))),
        remaining: typeof q.remainingPercentage === "number" ? q.remainingPercentage : usedPct === null ? 100 : 100 - usedPct,
        resetAt: q.resetAt || null,
      };
    });
}

export default function ConnectionRow({
  connection,
  proxyPools,
  isOAuth,
  isFirst,
  isLast,
  onMoveUp,
  onMoveDown,
  onToggleActive,
  onUpdateProxy,
  onEdit,
  onDelete,
  oneByOneStatus = null,
  autoPing = null,
  onTest = null,
  onSync = null,
  onCheckQuota = null,
  onToggleProtection = null,
  testResult = null,
  syncResult = null,
  quota = null,
  copied = null,
  onCopy = null,
}) {
  const [showProxyDropdown, setShowProxyDropdown] = useState(false);
  const [updatingProxy, setUpdatingProxy] = useState(false);
  const [quotaExpanded, setQuotaExpanded] = useState(false);
  const proxyDropdownRef = useRef(null);
  const proxyBtnRef = useRef(null);
  const [proxyDropdownStyle, setProxyDropdownStyle] = useState(null);

  const proxyPoolMap = new Map((proxyPools || []).map((pool) => [pool.id, pool]));
  const boundProxyPoolId = connection.providerSpecificData?.proxyPoolId || null;
  const boundProxyPool = boundProxyPoolId ? proxyPoolMap.get(boundProxyPoolId) : null;
  const hasLegacyProxy =
    connection.providerSpecificData?.connectionProxyEnabled === true &&
    !!connection.providerSpecificData?.connectionProxyUrl;
  const hasAnyProxy = !!boundProxyPoolId || hasLegacyProxy;
  const proxyDisplayText = boundProxyPool
    ? `Pool: ${boundProxyPool.name}${boundProxyPool.isActive === false ? " (inactive)" : ""}`
    : boundProxyPoolId
      ? `Pool: ${boundProxyPoolId} (inactive/missing)`
      : hasLegacyProxy
        ? `Legacy: ${connection.providerSpecificData?.connectionProxyUrl}`
        : "";
  const rateLimitProtected = connection.providerSpecificData?.rateLimitProtection === true;
  const syncedAt =
    syncResult?.at || connection.providerSpecificData?.syncedModelsAt || null;
  const syncedAgo = relativeAgo(syncedAt);
  const planLabel =
    typeof quota?.data?.plan === "string" && quota.data.plan.trim()
      ? quota.data.plan.trim()
      : null;
  const rows = quotaRows(quota?.data);
  const windowRows = rows.filter((row) => row.isWindow);
  const otherRows = rows
    .filter((row) => !row.isWindow)
    .sort((a, b) => a.remaining - b.remaining);
  const shownOtherRows = quotaExpanded
    ? otherRows
    : otherRows.slice(0, windowRows.length === 0 ? 3 : 1);
  const hiddenQuotaCount = Math.max(0, otherRows.length - shownOtherRows.length);

  const autoPingTooltip = (() => {
    if (!autoPing) return "";
    const activeModes = [];
    if (autoPing.reactiveOn) activeModes.push("On reset");
    if (autoPing.scheduleOn) activeModes.push(`Scheduled (${autoPing.scheduleSummary || "active"})`);
    if (activeModes.length > 0) return `Auto-ping active: ${activeModes.join(" + ")}. Click to configure.`;
    return autoPing.provider === "codex"
      ? "Auto-starts the next 5h Codex window after reset or on schedule. Click to configure."
      : "Auto-starts a new window on quota reset or fixed schedule. Click to configure.";
  })();

  const toggleProxyDropdown = () => {
    if (showProxyDropdown) {
      setShowProxyDropdown(false);
      return;
    }
    const rect = proxyBtnRef.current?.getBoundingClientRect();
    if (!rect) {
      setShowProxyDropdown(true);
      return;
    }
    const estimatedHeight = ((proxyPools?.length || 0) + 1) * 34 + 8;
    const spaceBelow = window.innerHeight - rect.bottom;
    const flipUp = spaceBelow < estimatedHeight && rect.top > spaceBelow;
    setProxyDropdownStyle({
      position: "fixed",
      right: Math.max(8, window.innerWidth - rect.right),
      ...(flipUp
        ? { bottom: window.innerHeight - rect.top + 4, maxHeight: Math.max(rect.top - 8, 120) }
        : { top: rect.bottom + 4, maxHeight: Math.max(spaceBelow - 8, 120) }),
    });
    setShowProxyDropdown(true);
  };

  useEffect(() => {
    if (!showProxyDropdown) return;
    const handleClick = (e) => {
      if (proxyDropdownRef.current?.contains(e.target) || proxyBtnRef.current?.contains(e.target)) return;
      setShowProxyDropdown(false);
    };
    const close = () => setShowProxyDropdown(false);
    document.addEventListener("mousedown", handleClick);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", close, true);
    };
  }, [showProxyDropdown]);

  const handleSelectProxy = async (poolId) => {
    setUpdatingProxy(true);
    try {
      await onUpdateProxy(poolId === "__none__" ? null : poolId);
    } finally {
      setUpdatingProxy(false);
      setShowProxyDropdown(false);
    }
  };

  const rowAuthType = connection.authType || (isOAuth ? "oauth" : "apikey");
  const isOAuthConnection = rowAuthType === "oauth";
  const isCookieConnection = rowAuthType === "cookie";
  const isLeaseConnection = rowAuthType === "mcode-lease";
  const authIcon = isLeaseConnection ? "desktop_windows" : isCookieConnection ? "cookie" : isOAuthConnection ? "lock" : "key";
  const authLabel = isLeaseConnection ? "Desktop Lease" : isOAuthConnection ? "OAuth" : isCookieConnection ? "Cookie" : "API Key";
  const rawDisplayName =
    connection.name?.trim() ||
    connection.email?.trim() ||
    connection.displayName?.trim() ||
    (isLeaseConnection ? "Desktop Lease" : isOAuthConnection ? "OAuth Account" : isCookieConnection ? "Cookie Account" : "API Key");
  const displayName = maskEmail(rawDisplayName);
  const secondaryRaw =
    connection.name?.trim() && connection.email?.trim() && connection.name.trim() !== connection.email.trim()
      ? connection.email.trim()
      : connection.name?.trim() && connection.displayName?.trim() && connection.name.trim() !== connection.displayName.trim()
        ? connection.displayName.trim()
        : null;
  const secondaryDisplayName = secondaryRaw ? maskEmail(secondaryRaw) : null;

  const [isCooldown, setIsCooldown] = useState(false);
  const modelLockUntil =
    Object.entries(connection)
      .filter(([k]) => k.startsWith("modelLock_"))
      .map(([, v]) => v)
      .filter(Boolean)
      .sort()[0] || null;

  useEffect(() => {
    const checkCooldown = () => {
      const until =
        Object.entries(connection)
          .filter(([k]) => k.startsWith("modelLock_"))
          .map(([, v]) => v)
          .filter((v) => v && new Date(v).getTime() > Date.now())
          .sort()[0] || null;
      setIsCooldown(!!until);
    };
    checkCooldown();
    const interval = modelLockUntil ? setInterval(checkCooldown, 1000) : null;
    return () => {
      if (interval) clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelLockUntil]);

  const effectiveStatus =
    connection.testStatus === "unavailable" && !isCooldown ? "active" : connection.testStatus;
  const statusLabel =
    connection.isActive === false
      ? "disabled"
      : effectiveStatus === "active" || !effectiveStatus
        ? "connected"
        : effectiveStatus;

  const oneByOneLabel = !oneByOneStatus
    ? null
    : oneByOneStatus.state === "failed" && oneByOneStatus.error
      ? `failed: ${oneByOneStatus.error}`
      : oneByOneStatus.state;
  const oneByOneVariant =
    oneByOneStatus?.state === "success"
      ? "success"
      : oneByOneStatus?.state === "failed"
        ? "error"
        : oneByOneStatus?.state === "testing"
          ? "primary"
          : "default";

  const iconButtonClass =
    "inline-flex size-8 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/5 disabled:opacity-50";

  return (
    <div
      className={`group flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg p-3 transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.02] ${
        connection.isActive === false ? "opacity-60" : ""
      }`}
    >
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-2 sm:gap-3">
        <div className="flex shrink-0 flex-col">
          <button
            onClick={onMoveUp}
            disabled={isFirst}
            aria-label="Move up"
            className={`rounded p-0.5 ${isFirst ? "cursor-not-allowed text-text-muted/30" : "text-text-muted hover:bg-sidebar hover:text-primary"}`}
          >
            <span className="material-symbols-outlined text-sm">keyboard_arrow_up</span>
          </button>
          <button
            onClick={onMoveDown}
            disabled={isLast}
            aria-label="Move down"
            className={`rounded p-0.5 ${isLast ? "cursor-not-allowed text-text-muted/30" : "text-text-muted hover:bg-sidebar hover:text-primary"}`}
          >
            <span className="material-symbols-outlined text-sm">keyboard_arrow_down</span>
          </button>
        </div>
        <span className="material-symbols-outlined mt-0.5 hidden shrink-0 text-base text-text-muted sm:inline-block">
          {authIcon}
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-medium sm:truncate" title={displayName}>
            {displayName}
          </p>
          {secondaryDisplayName && (
            <p className="truncate text-xs text-text-muted">{secondaryDisplayName}</p>
          )}
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
            <Badge variant={getConnectionStatusVariant(connection.isActive, effectiveStatus)} size="sm" dot>
              {statusLabel}
            </Badge>
            {planLabel && (
              <Badge variant="primary" size="sm" className="capitalize">
                {planLabel}
              </Badge>
            )}
            <Badge variant="default" size="sm">
              {authLabel}
            </Badge>
            {(() => {
              const summary = connectionAllowlistSummary(connection, connection.provider);
              return (
                <Badge
                  variant={summary.kind === "broken" ? "error" : summary.kind === "passthrough" ? "default" : "primary"}
                  size="sm"
                >
                  {summary.label}
                </Badge>
              );
            })()}
            {isCooldown && connection.isActive !== false && <CooldownTimer until={modelLockUntil} />}
            {connection.lastError && connection.isActive !== false && (
              <span className="max-w-full truncate text-xs text-red-500 sm:max-w-[300px]" title={connection.lastError}>
                {connection.lastError}
              </span>
            )}
            <span className="text-xs text-text-muted">#{(connection.priority ?? 0) + 1}</span>
            {connection.id && (
              <button
                type="button"
                onClick={() => onCopy?.(connection.id, `connection-${connection.id}`)}
                title="Copy connection ID"
                aria-label="Copy connection ID"
                className="inline-flex max-w-[150px] items-center gap-1 rounded bg-black/5 px-1.5 py-0.5 font-mono text-[10px] text-text-muted transition-colors hover:text-primary dark:bg-white/5"
              >
                <span className="truncate">{connection.id.slice(0, 8)}…</span>
                <span className="material-symbols-outlined text-[11px]">
                  {copied === `connection-${connection.id}` ? "check" : "content_copy"}
                </span>
              </button>
            )}
            {connection.globalPriority != null && (
              <span className="text-xs text-text-muted">Auto: {connection.globalPriority}</span>
            )}
            {oneByOneLabel && (
              <Badge variant={oneByOneVariant} size="sm">
                {oneByOneLabel}
              </Badge>
            )}
            {testResult && (
              <Badge
                variant={testResult.state === "ok" ? "success" : testResult.state === "error" ? "error" : "primary"}
                size="sm"
                title={testResult.error || undefined}
              >
                {testResult.state === "testing" ? "Testing..." : testResult.label}
              </Badge>
            )}
            {syncResult?.state === "error" && (
              <Badge variant="error" size="sm" title={syncResult.error || undefined}>
                {syncResult.label}
              </Badge>
            )}
            {onToggleProtection && (
              <button
                type="button"
                onClick={() => onToggleProtection(!rateLimitProtected)}
                aria-pressed={rateLimitProtected}
                title={
                  rateLimitProtected
                    ? "Disable rate-limit protection"
                    : "Enable rate-limit protection (rests at least 60s after a 429)"
                }
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  rateLimitProtected
                    ? "bg-emerald-500/15 text-emerald-600 hover:bg-emerald-500/25 dark:text-emerald-400"
                    : "bg-black/[0.04] text-text-muted hover:text-text-main dark:bg-white/[0.05]"
                }`}
              >
                <span className="material-symbols-outlined text-[13px]">shield</span>
                {rateLimitProtected ? "Protected" : "Unprotected"}
              </button>
            )}
            {onCheckQuota && (
              <button
                type="button"
                onClick={onCheckQuota}
                disabled={quota?.state === "loading"}
                className="inline-flex items-center gap-1 rounded-full bg-black/[0.04] px-2 py-0.5 text-[11px] font-medium text-text-main transition-colors hover:bg-black/[0.07] disabled:opacity-50 dark:bg-white/[0.05] dark:hover:bg-white/[0.08]"
              >
                <span
                  className="material-symbols-outlined text-[13px]"
                  style={quota?.state === "loading" ? { animation: "spin 1s linear infinite" } : undefined}
                >
                  {quota?.state === "loading" ? "progress_activity" : "data_usage"}
                </span>
                Quota
              </button>
            )}
            {onSync && (
              <>
                <button
                  type="button"
                  onClick={onSync}
                  disabled={syncResult?.state === "syncing"}
                  className="inline-flex items-center gap-1 rounded-full bg-black/[0.04] px-2 py-0.5 text-[11px] font-medium text-text-main transition-colors hover:bg-black/[0.07] disabled:opacity-50 dark:bg-white/[0.05] dark:hover:bg-white/[0.08]"
                >
                  <span
                    className="material-symbols-outlined text-[13px]"
                    style={syncResult?.state === "syncing" ? { animation: "spin 1s linear infinite" } : undefined}
                  >
                    {syncResult?.state === "syncing" ? "progress_activity" : "sync"}
                  </span>
                  Sync
                </button>
                <span className="text-xs text-text-muted" title={syncedAt || undefined}>
                  {syncedAgo ? `Synced ${syncedAgo}` : "Never synced"}
                </span>
              </>
            )}
          </div>

          {quota && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
              {quota.state === "loading" ? (
                <span className="text-text-muted">Loading quota...</span>
              ) : quota.state === "error" ? (
                <span className="text-red-500">{quota.error}</span>
              ) : rows.length > 0 ? (
                <>
                  {[...windowRows, ...shownOtherRows].map((row) => (
                    <span
                      key={row.key}
                      title={`${row.label}${row.resetAt ? ` — resets ${new Date(row.resetAt).toLocaleString()}` : ""}`}
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium ${
                        row.remaining <= 10
                          ? "bg-red-500/15 text-red-600 dark:text-red-400"
                          : row.remaining <= 30
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                            : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                      }`}
                    >
                      {row.shortLabel}
                      {row.usedPct === null ? " —" : ` ${row.usedPct}%`}
                    </span>
                  ))}
                  {hiddenQuotaCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setQuotaExpanded(true)}
                      className="rounded bg-black/[0.05] px-1.5 py-0.5 font-medium text-text-muted dark:bg-white/[0.06]"
                      title="Show more quota windows"
                    >
                      +{hiddenQuotaCount}
                    </button>
                  )}
                  {quotaExpanded && otherRows.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setQuotaExpanded(false)}
                      className="inline-flex items-center text-text-muted"
                      aria-label="Show fewer quota windows"
                    >
                      <span className="material-symbols-outlined text-[16px]">expand_less</span>
                    </button>
                  )}
                  {onCheckQuota && (
                    <button
                      type="button"
                      onClick={onCheckQuota}
                      disabled={quota.state === "loading"}
                      className="inline-flex items-center text-text-muted hover:text-primary disabled:opacity-50"
                      title="Refresh quota"
                      aria-label="Refresh quota"
                    >
                      <span className="material-symbols-outlined text-[15px]">refresh</span>
                    </button>
                  )}
                  {quota.fetchedAt && (
                    <span className="text-[11px] text-text-muted/80">{relativeAgo(quota.fetchedAt)}</span>
                  )}
                </>
              ) : quota.summary ? (
                <span className={quota.summary.kind === "error" ? "text-red-500" : "text-text-muted"}>
                  {quota.summary.text}
                </span>
              ) : null}
              <Link href="/dashboard/quota" className="text-primary hover:underline">
                View Quota
              </Link>
            </div>
          )}

          {hasAnyProxy && (
            <p className="mt-1 max-w-full truncate text-[11px] text-text-muted sm:max-w-[420px]" title={proxyDisplayText}>
              {proxyDisplayText}
            </p>
          )}
        </div>
      </div>

      <div className="flex w-full flex-wrap items-center justify-end gap-1 sm:w-auto">
        <button
          type="button"
          onClick={toggleProxyDropdown}
          className={`${iconButtonClass} ${hasAnyProxy ? "text-primary" : ""}`}
          disabled={updatingProxy}
          title="Proxy"
          aria-label="Proxy"
        >
          <span className="material-symbols-outlined text-[18px]">
            {updatingProxy ? "progress_activity" : "vpn_lock"}
          </span>
        </button>
        {showProxyDropdown &&
          createPortal(
            <div
              ref={proxyDropdownRef}
              style={proxyDropdownStyle}
              className="z-50 max-w-[78vw] min-w-[160px] overflow-y-auto rounded-lg border border-border bg-bg py-1 shadow-lg"
            >
              <button
                onClick={() => handleSelectProxy("__none__")}
                className={`w-full px-3 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5 ${!boundProxyPoolId ? "font-medium text-primary" : "text-text-main"}`}
              >
                None
              </button>
              {(proxyPools || []).map((pool) => (
                <button
                  key={pool.id}
                  onClick={() => handleSelectProxy(pool.id)}
                  className={`w-full px-3 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5 ${boundProxyPoolId === pool.id ? "font-medium text-primary" : "text-text-main"}`}
                >
                  {pool.name}
                  {pool.isActive === false ? " (inactive)" : ""}
                </button>
              ))}
              {(proxyPools || []).length === 0 && (
                <p className="px-3 py-1.5 text-xs text-text-muted">No proxy pools</p>
              )}
            </div>,
            document.body
          )}
        <button type="button" onClick={onEdit} className={iconButtonClass} title="Credentials" aria-label="Credentials">
          <span className="material-symbols-outlined text-[18px]">key</span>
        </button>
        {onTest && (
          <button
            type="button"
            onClick={onTest}
            disabled={testResult?.state === "testing"}
            className="inline-flex h-8 items-center gap-1 rounded-full border border-border px-2.5 text-xs font-medium text-text-main transition-colors hover:bg-black/[0.04] disabled:opacity-50 dark:hover:bg-white/[0.05]"
          >
            <span
              className="material-symbols-outlined text-[15px]"
              style={testResult?.state === "testing" ? { animation: "spin 1s linear infinite" } : undefined}
            >
              {testResult?.state === "testing" ? "progress_activity" : "science"}
            </span>
            Test message
          </button>
        )}
        {onSync && (
          <button
            type="button"
            onClick={onSync}
            disabled={syncResult?.state === "syncing"}
            className={iconButtonClass}
            title="Sync models"
            aria-label="Sync models"
          >
            <span
              className="material-symbols-outlined text-[18px]"
              style={syncResult?.state === "syncing" ? { animation: "spin 1s linear infinite" } : undefined}
            >
              refresh
            </span>
          </button>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={connection.isActive ?? true}
          aria-label={(connection.isActive ?? true) ? "Disable connection" : "Enable connection"}
          title={(connection.isActive ?? true) ? "Disable connection" : "Enable connection"}
          onClick={() => onToggleActive(!(connection.isActive ?? true))}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
            (connection.isActive ?? true) ? "bg-[#FFB59E]" : "bg-black/15 dark:bg-white/15"
          }`}
        >
          <span
            className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${
              (connection.isActive ?? true) ? "left-[22px]" : "left-0.5"
            }`}
          />
        </button>
        <button type="button" onClick={onEdit} className={iconButtonClass} title="Edit" aria-label="Edit">
          <span className="material-symbols-outlined text-[18px]">edit</span>
        </button>
        <button
          type="button"
          ref={proxyBtnRef}
          onClick={toggleProxyDropdown}
          className={`${iconButtonClass} ${hasAnyProxy ? "text-primary" : ""}`}
          title="Proxy"
          aria-label="Proxy"
        >
          <span className="material-symbols-outlined text-[18px]">lan</span>
        </button>
        {autoPing && (
          <Tooltip text={autoPingTooltip}>
            <button
              type="button"
              onClick={autoPing.onConfigure}
              className={`${iconButtonClass} ${autoPing.isActive ? "text-primary" : ""}`}
              title="Auto-ping"
              aria-label="Auto-ping"
            >
              <span className="material-symbols-outlined text-[18px]">bolt</span>
            </button>
          </Tooltip>
        )}
        <button
          type="button"
          onClick={onDelete}
          className="inline-flex size-8 items-center justify-center rounded-full text-red-500 transition-colors hover:bg-red-500/10"
          title="Delete"
          aria-label="Delete"
        >
          <span className="material-symbols-outlined text-[18px]">delete</span>
        </button>
      </div>
    </div>
  );
}

ConnectionRow.propTypes = {
  connection: PropTypes.object.isRequired,
  proxyPools: PropTypes.array,
  isOAuth: PropTypes.bool.isRequired,
  isFirst: PropTypes.bool.isRequired,
  isLast: PropTypes.bool.isRequired,
  onMoveUp: PropTypes.func.isRequired,
  onMoveDown: PropTypes.func.isRequired,
  onToggleActive: PropTypes.func.isRequired,
  onUpdateProxy: PropTypes.func,
  onEdit: PropTypes.func.isRequired,
  onDelete: PropTypes.func.isRequired,
  oneByOneStatus: PropTypes.object,
  autoPing: PropTypes.object,
  onTest: PropTypes.func,
  onSync: PropTypes.func,
  onCheckQuota: PropTypes.func,
  onToggleProtection: PropTypes.func,
  testResult: PropTypes.object,
  syncResult: PropTypes.object,
  quota: PropTypes.object,
  copied: PropTypes.string,
  onCopy: PropTypes.func,
};
