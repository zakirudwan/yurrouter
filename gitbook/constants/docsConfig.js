import { DEFAULT_LANG } from "./languages";

// Navigation structure (slugs are shared). Labels are per-language.
const NAV_STRUCTURE = [
  {
    key: "gettingStarted",
    items: [
      { key: "introduction", slug: "" },
      { key: "quickStart", slug: "getting-started/quick-start" },
      { key: "installation", slug: "getting-started/installation" }
    ]
  },
  {
    key: "providers",
    items: [
      { key: "subscription", slug: "providers/subscription" },
      { key: "cheap", slug: "providers/cheap" },
      { key: "free", slug: "providers/free" }
    ]
  },
  {
    key: "features",
    items: [
      { key: "smartRouting", slug: "features/smart-routing" },
      { key: "combos", slug: "features/combos" },
      { key: "quotaTracking", slug: "features/quota-tracking" }
    ]
  },
  {
    key: "integration",
    items: [
      { key: "claudeCode", slug: "integration/claude-code" },
      { key: "codex", slug: "integration/codex" },
      { key: "cursor", slug: "integration/cursor" },
      { key: "cline", slug: "integration/cline" },
      { key: "roo", slug: "integration/roo" },
      { key: "continue", slug: "integration/continue" },
      { key: "otherTools", slug: "integration/other-tools" }
    ]
  },
  {
    key: "deployment",
    items: [
      { key: "localhost", slug: "deployment/localhost" },
      { key: "cloud", slug: "deployment/cloud" }
    ]
  },
  {
    key: "help",
    items: [
      { key: "troubleshooting", slug: "troubleshooting" },
      { key: "faq", slug: "faq" }
    ]
  }
];

// Translations for section/item titles (2 langs).
const TRANSLATIONS = {
  en: {
    gettingStarted: "Getting Started",
    introduction: "Introduction",
    quickStart: "Quick Start",
    installation: "Installation",
    providers: "Providers",
    subscription: "Subscription (Maximize)",
    cheap: "Cheap (Backup)",
    free: "Free (Fallback)",
    features: "Features",
    smartRouting: "Smart Routing",
    combos: "Combos & Fallback",
    quotaTracking: "Quota Tracking",
    integration: "Integration",
    claudeCode: "Claude Code",
    codex: "OpenAI Codex",
    cursor: "Cursor",
    cline: "Cline",
    roo: "Roo",
    continue: "Continue",
    otherTools: "Other Tools",
    deployment: "Deployment",
    localhost: "Localhost",
    cloud: "Cloud (VPS/Docker)",
    help: "Help",
    troubleshooting: "Troubleshooting",
    faq: "FAQ",
    goToApp: "Go to App",
    selectLanguage: "Select Language",
    onThisPage: "On this page",
    heroTitle: "Welcome to YurRouter",
    heroTagline: "Use Claude, Codex, Gemini for FREE • Ultra-cheap alternatives from $0.20/1M tokens",
    heroIntro: "YurRouter is an AI model router that maximizes your subscription value and minimizes costs through intelligent routing and automatic fallback.",
    heroCtaStart: "Quick Start"
  },
  id: {
    gettingStarted: "Memulai",
    introduction: "Pendahuluan",
    quickStart: "Mulai Cepat",
    installation: "Instalasi",
    providers: "Provider",
    subscription: "Langganan (Maksimalkan)",
    cheap: "Murah (Cadangan)",
    free: "Gratis (Fallback)",
    features: "Fitur",
    smartRouting: "Routing Pintar",
    combos: "Kombinasi & Fallback",
    quotaTracking: "Pelacakan Kuota",
    integration: "Integrasi",
    claudeCode: "Claude Code",
    codex: "OpenAI Codex",
    cursor: "Cursor",
    cline: "Cline",
    roo: "Roo",
    continue: "Continue",
    otherTools: "Tool Lainnya",
    deployment: "Deployment",
    localhost: "Localhost",
    cloud: "Cloud (VPS/Docker)",
    help: "Bantuan",
    troubleshooting: "Pemecahan Masalah",
    faq: "FAQ",
    goToApp: "Buka Aplikasi",
    selectLanguage: "Pilih Bahasa",
    onThisPage: "Di halaman ini",
    heroTitle: "Selamat Datang di YurRouter",
    heroTagline: "Pakai Claude, Codex, Gemini GRATIS • Alternatif super murah mulai $0.20/1M token",
    heroIntro: "YurRouter adalah router model AI yang memaksimalkan nilai langganan Anda dan meminimalkan biaya lewat routing cerdas dan fallback otomatis.",
    heroCtaStart: "Mulai Cepat"
  },
};

// Translate one key for given language with fallback to default.
export function t(lang, key) {
  return TRANSLATIONS[lang]?.[key] || TRANSLATIONS[DEFAULT_LANG][key] || key;
}

// Build localized navigation for sidebar.
export function getNavigation(lang) {
  return NAV_STRUCTURE.map(section => ({
    key: section.key,
    title: t(lang, section.key),
    items: section.items.map(item => ({
      key: item.key,
      slug: item.slug,
      title: t(lang, item.key)
    }))
  }));
}

// Static config (logo, urls, default English nav for backward compatibility).
export const DOCS_CONFIG = {
  title: "YurRouter Documentation",
  description: "Smart AI model router - Maximize subscriptions, minimize costs",
  logo: "YurRouter",
  appUrl: "https://zakirudwan.github.io/yurrouter",
  githubUrl: "https://github.com/zakirudwan/yurrouter",
  navigation: getNavigation(DEFAULT_LANG)
};
