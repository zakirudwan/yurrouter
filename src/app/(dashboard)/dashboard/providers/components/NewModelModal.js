// New-model entry point adapted from OmniRoute cc595e50
// (src/app/(dashboard)/dashboard/providers/components/NewModelsButton.tsx).
// Copyright (c) 2026 Cheaper Inference - Created by Diego Souza.
// Licensed under the MIT License; see LICENSE-OMNIROUTE.
//
// YurRouter has no new-models inbox, so this maps the button to the
// existing Add Custom Model flow: choose a registry provider, then save
// through POST /api/models/custom.

"use client";

import { useMemo, useState } from "react";
import PropTypes from "prop-types";
import Button from "@/shared/components/Button";
import Modal from "@/shared/components/Modal";
import Select from "@/shared/components/Select";
import { translate } from "@/i18n/runtime";
import AddCustomModelModal from "../[id]/AddCustomModelModal";

export default function NewModelModal({ isOpen, onClose, catalog, onAdded }) {
  const [providerId, setProviderId] = useState("");
  const [showAddModel, setShowAddModel] = useState(false);
  const [error, setError] = useState("");

  const providers = useMemo(
    () =>
      (catalog || [])
        .filter((provider) => !provider.hidden)
        .sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [catalog],
  );
  const selectedProvider = providers.find((provider) => provider.id === providerId);

  const handleClose = () => {
    setShowAddModel(false);
    setError("");
    onClose();
  };

  const handleSave = async (modelId, type, caps, transport) => {
    if (!selectedProvider) return;
    const response = await fetch("/api/models/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerAlias: selectedProvider.alias || selectedProvider.id,
        id: modelId,
        type,
        ...(caps ? { caps } : {}),
        ...(transport ? { transport } : {}),
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      setError(data.error || "Failed to add custom model");
      return;
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("customModelChanged"));
    }
    await onAdded?.(selectedProvider, modelId);
    handleClose();
  };

  return (
    <>
      <Modal isOpen={isOpen && !showAddModel} onClose={handleClose} title="New model">
        <div className="flex flex-col gap-4">
          <p className="text-sm text-text-muted">
            Choose a provider, then add a model ID that is not in its built-in catalog.
          </p>
          <Select
            label={translate("Provider")}
            value={providerId}
            onChange={(event) => {
              setProviderId(event.target.value);
              setError("");
            }}
            placeholder={translate("Select a provider")}
            options={providers.map((provider) => ({
              value: provider.id,
              label: provider.name,
            }))}
          />
          {error && <p className="text-sm text-red-500">{translate(error)}</p>}
          <div className="flex gap-2">
            <Button variant="ghost" fullWidth onClick={handleClose}>
              Cancel
            </Button>
            <Button
              fullWidth
              disabled={!selectedProvider}
              onClick={() => setShowAddModel(true)}
            >
              Continue
            </Button>
          </div>
        </div>
      </Modal>

      {selectedProvider && (
        <AddCustomModelModal
          isOpen={isOpen && showAddModel}
          providerAlias={selectedProvider.alias || selectedProvider.id}
          providerDisplayAlias={selectedProvider.alias || selectedProvider.id}
          onSave={handleSave}
          onClose={() => setShowAddModel(false)}
        />
      )}
    </>
  );
}

NewModelModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  catalog: PropTypes.arrayOf(PropTypes.object),
  onAdded: PropTypes.func,
};
