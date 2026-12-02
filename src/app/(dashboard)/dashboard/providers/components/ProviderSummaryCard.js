// Provider summary card adapted from OmniRoute cc595e50
// (src/app/(dashboard)/dashboard/providers/components/ProviderSummaryCard.tsx,
// ProviderDisplayModeControl.tsx, and CategoryDot.tsx).
// Copyright (c) 2026 Cheaper Inference - Created by Diego Souza.
// Licensed under the MIT License; see LICENSE-OMNIROUTE.

"use client";

import PropTypes from "prop-types";
import Button from "@/shared/components/Button";
import Card from "@/shared/components/Card";
import Input from "@/shared/components/Input";
import { translate } from "@/i18n/runtime";
import {
  PROVIDER_MEDIA_FILTERS,
  PROVIDER_SUMMARY_CATEGORIES,
} from "../providerSummary";

const DISPLAY_MODES = [
  { id: "all", label: "All", icon: "view_module" },
  { id: "configured", label: "Configured", icon: "check_circle" },
  { id: "compact", label: "Compact", icon: "view_agenda" },
];

const ACTION_BUTTON_CLASS =
  "!h-9 !rounded-full !px-4 !text-[15px] !font-medium";
const SECONDARY_ACTION_CLASS =
  "!border-border !bg-transparent !text-text-main hover:!bg-surface-2";
const FILTER_BUTTON_CLASS =
  "grow justify-center gap-1.5 !h-9 !rounded-full !px-3 !text-sm !font-medium sm:grow-0";

function SearchField({ value, onChange, placeholder, icon }) {
  return (
    <div className="relative min-w-[140px] flex-1">
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={translate(placeholder)}
        aria-label={translate(placeholder.replace(/\.\.\.$/, ""))}
        icon={icon}
        inputClassName={`!h-10 !rounded-[10px] !border-border !bg-transparent !py-2 !text-[15px] sm:!text-sm ${
          value ? "!pr-9" : ""
        }`}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          className="absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-2 hover:text-text-main"
          aria-label={translate("Clear search")}
        >
          <span className="material-symbols-outlined text-[18px]">close</span>
        </button>
      )}
    </div>
  );
}

SearchField.propTypes = {
  value: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  placeholder: PropTypes.string.isRequired,
  icon: PropTypes.string.isRequired,
};

function CategoryMarker({ marker }) {
  if (!marker) return null;
  return (
    <span
      aria-hidden="true"
      className={`size-2 shrink-0 ${marker.shape === "circle" ? "rounded-full" : "rounded-[2px]"}`}
      style={{ backgroundColor: marker.color }}
    />
  );
}

CategoryMarker.propTypes = {
  marker: PropTypes.shape({
    color: PropTypes.string.isRequired,
    shape: PropTypes.oneOf(["circle", "square"]).isRequired,
  }),
};

export default function ProviderSummaryCard({
  searchQuery,
  setSearchQuery,
  modelSearchQuery,
  setModelSearchQuery,
  displayMode,
  onDisplayModeChange,
  onGuidedTour,
  onImportFromFile,
  onNewModel,
  onImportOAuthExport,
  onTestAll,
  testingMode,
  activeCategory,
  onCategoryChange,
  summaryStats,
  activeMediaKind,
  onMediaKindChange,
}) {
  return (
    <Card padding="sm">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <SearchField
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Search providers..."
            icon="search"
          />
          <SearchField
            value={modelSearchQuery}
            onChange={setModelSearchQuery}
            placeholder="Search by model..."
            icon="psychology"
          />

          <div
            className="flex w-full items-center rounded-[10px] border border-border bg-black/[0.02] p-0.5 dark:bg-white/[0.03] sm:w-auto"
            role="radiogroup"
            aria-label={translate("Provider display mode")}
          >
            {DISPLAY_MODES.map((option) => {
              const isActive = displayMode === option.id;
              return (
                <label
                  key={option.id}
                  className={`inline-flex h-8 grow cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:grow-0 ${
                    isActive
                      ? "bg-bg text-text-main shadow-sm dark:bg-black/40"
                      : "text-text-muted hover:bg-surface-2/70 hover:text-text-main"
                  }`}
                >
                  <input
                    type="radio"
                    name="provider-display-mode"
                    value={option.id}
                    checked={isActive}
                    onChange={() => onDisplayModeChange(option.id)}
                    className="sr-only"
                  />
                  <span className="material-symbols-outlined text-[14px]">
                    {option.icon}
                  </span>
                  <span>{option.label}</span>
                </label>
              );
            })}
          </div>

          <Button
            size="sm"
            icon="add"
            onClick={onGuidedTour}
            className={`${ACTION_BUTTON_CLASS} !bg-[#FFB59E] !text-black hover:!bg-[#FFA88F]`}
          >
            Guided Tour
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon="upload_file"
            onClick={onImportFromFile}
            className={`${ACTION_BUTTON_CLASS} ${SECONDARY_ACTION_CLASS}`}
          >
            Import from file
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon="new_releases"
            onClick={onNewModel}
            className={`${ACTION_BUTTON_CLASS} ${SECONDARY_ACTION_CLASS}`}
          >
            New model
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon="key_vertical"
            onClick={onImportOAuthExport}
            className={`${ACTION_BUTTON_CLASS} ${SECONDARY_ACTION_CLASS}`}
          >
            Import OAuth export
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon="play_arrow"
            loading={testingMode === "all"}
            disabled={!!testingMode}
            onClick={onTestAll}
            className={`${ACTION_BUTTON_CLASS} ${SECONDARY_ACTION_CLASS}`}
            title={translate("Test All")}
          >
            {testingMode === "all" ? "Testing..." : "Test All"}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          {PROVIDER_SUMMARY_CATEGORIES.map((category) => {
            const isActive = activeCategory === category.id;
            const stat = summaryStats[category.id] || { configured: 0, total: 0 };
            return (
              <Button
                key={category.id}
                size="sm"
                variant={isActive ? "secondary" : "ghost"}
                aria-pressed={isActive}
                onClick={() => onCategoryChange(category.id)}
                className={`${FILTER_BUTTON_CLASS} !text-text-main ${
                  isActive
                    ? "!border-border !bg-surface-2"
                    : "!bg-transparent hover:!bg-surface-2"
                }`}
                title={translate(category.label)}
              >
                <CategoryMarker marker={category.marker} />
                <span>{category.label}</span>
                <span className="text-[11px] text-text-muted">
                  {stat.configured}/{stat.total}
                </span>
              </Button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <span className="mr-1 text-[11px] font-medium uppercase tracking-wide text-text-muted">
            Media
          </span>
          {PROVIDER_MEDIA_FILTERS.map((filter) => {
            const isActive = activeMediaKind === filter.id;
            return (
              <Button
                key={filter.id}
                size="sm"
                variant={isActive ? "secondary" : "ghost"}
                icon={filter.icon}
                aria-pressed={isActive}
                onClick={() => onMediaKindChange(isActive ? null : filter.id)}
                className={`${FILTER_BUTTON_CLASS} !text-text-main ${
                  isActive
                    ? "!border-border !bg-surface-2"
                    : "!bg-transparent hover:!bg-surface-2"
                }`}
              >
                <span data-i18n-skip>{filter.label}</span>
              </Button>
            );
          })}
          {activeMediaKind && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onMediaKindChange(null)}
              className={`${FILTER_BUTTON_CLASS} !bg-transparent !text-text-muted underline-offset-2 hover:!bg-surface-2 hover:underline`}
            >
              Clear filter
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

ProviderSummaryCard.propTypes = {
  searchQuery: PropTypes.string.isRequired,
  setSearchQuery: PropTypes.func.isRequired,
  modelSearchQuery: PropTypes.string.isRequired,
  setModelSearchQuery: PropTypes.func.isRequired,
  displayMode: PropTypes.oneOf(["all", "configured", "compact"]).isRequired,
  onDisplayModeChange: PropTypes.func.isRequired,
  onGuidedTour: PropTypes.func.isRequired,
  onImportFromFile: PropTypes.func.isRequired,
  onNewModel: PropTypes.func.isRequired,
  onImportOAuthExport: PropTypes.func.isRequired,
  onTestAll: PropTypes.func.isRequired,
  testingMode: PropTypes.string,
  activeCategory: PropTypes.string.isRequired,
  onCategoryChange: PropTypes.func.isRequired,
  summaryStats: PropTypes.objectOf(
    PropTypes.shape({
      configured: PropTypes.number.isRequired,
      total: PropTypes.number.isRequired,
    }),
  ).isRequired,
  activeMediaKind: PropTypes.string,
  onMediaKindChange: PropTypes.func.isRequired,
};
