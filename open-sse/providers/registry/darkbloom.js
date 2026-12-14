// Source: OmniRoute 053b89ed (belum rilis; stable v3.8.55), registry wave C5. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "darkbloom", alias: "darkbloom",
  display: { name: "Darkbloom", icon: "router", color: "#7C2D12", textIcon: "DB", website: "https://darkbloom.ai/", notice: { text: "Prabayar (deposit min $0.50). Prompt jalan di Mac pihak ketiga — jangan kirim data sensitif.", apiKeyUrl: "https://darkbloom.ai/" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://api.darkbloom.dev/v1/chat/completions" },
  modelsFetcher: { url: "https://api.darkbloom.dev/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
