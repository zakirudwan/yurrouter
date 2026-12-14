// Source: OmniRoute 053b89ed (belum rilis; stable v3.8.55), registry wave C5. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "getnadir", alias: "getnadir",
  display: { name: "Nadir", icon: "router", color: "#0F766E", textIcon: "NA", website: "https://getnadir.com/", notice: { text: "Aggregator berbayar: 50 routing-request/bln pertama tanpa fee Nadir, sesudahnya $0.002/req + inference ditagih provider upstream. Bukan free pool.", apiKeyUrl: "https://getnadir.com/" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://api.getnadir.com/v1/chat/completions" },
  modelsFetcher: { url: "https://api.getnadir.com/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
