// Shared Components - Export all
//
// Perf (1 Des 2026): modal-modal berat di bawah ini dulunya di-export
// statis dari barrel, jadi ikut terbawa ke SETIAP halaman dashboard
// (tree-shaking barrel tidak jalan) — termasuk ModelSelectModal yang
// menyeret katalog 1.808 model + tabel capabilities open-sse (~380KB JS)
// ke halaman yang bahkan tidak pernah membuka modal itu. Sekarang mereka
// di-load malas (next/dynamic): chunk-nya baru diunduh saat modal
// benar-benar dibuka. Komponen kecil/inline tetap statis.
import dynamic from "next/dynamic";

export { default as Button } from "./Button";
export { default as Input } from "./Input";
export { default as Select } from "./Select";
export { default as Card } from "./Card";
export { default as Modal, ConfirmModal } from "./Modal";
export { default as Loading, Spinner, PageLoading, Skeleton, CardSkeleton } from "./Loading";
export { default as Avatar } from "./Avatar";
export { default as Badge } from "./Badge";
export { default as Toggle } from "./Toggle";
export { default as ThemeToggle } from "./ThemeToggle";
export { ThemeProvider } from "./ThemeProvider";
export { default as Sidebar } from "./Sidebar";
export { default as Ribbon5 } from "./Ribbon5";
export { default as Header } from "./Header";
export { default as Footer } from "./Footer";
export { default as LanguageSwitcher } from "./LanguageSwitcher";
export { default as HeaderMenu } from "./HeaderMenu";
export { default as RequestLogger } from "./RequestLogger";
export { default as KiroOAuthWrapper } from "./KiroOAuthWrapper";
export { default as NoAuthProxyCard } from "./NoAuthProxyCard";
export { default as SegmentedControl } from "./SegmentedControl";
export { default as Tooltip } from "./Tooltip";
export { default as ProviderInfoCard } from "./ProviderInfoCard";
export { default as CapacityBadges } from "./CapacityBadges";
export { default as ModelPicker } from "./ModelPicker";
export { default as AccountPicker } from "./AccountPicker";

// Heavy modals — lazy-loaded on first open, never in the initial bundle.
export const OAuthModal = dynamic(() => import("./OAuthModal"));
export const ModelSelectModal = dynamic(() => import("./ModelSelectModal"));
export const ManualConfigModal = dynamic(() => import("./ManualConfigModal"));
export const ComboFormModal = dynamic(() => import("./ComboFormModal"));
export const McpMarketplaceModal = dynamic(() => import("./McpMarketplaceModal"));
export const ChangelogModal = dynamic(() => import("./ChangelogModal"));
export const KiroAuthModal = dynamic(() => import("./KiroAuthModal"));
export const KiroSocialOAuthModal = dynamic(() => import("./KiroSocialOAuthModal"));
export const CursorAuthModal = dynamic(() => import("./CursorAuthModal"));
export const ZedAuthModal = dynamic(() => import("./ZedAuthModal"));
export const XiaomiMimoAuthModal = dynamic(() => import("./XiaomiMimoAuthModal"));
export const IFlowCookieModal = dynamic(() => import("./IFlowCookieModal"));
export const GitLabAuthModal = dynamic(() => import("./GitLabAuthModal"));
export const EditConnectionModal = dynamic(() => import("./EditConnectionModal"));
export const AddCustomEmbeddingModal = dynamic(() => import("./AddCustomEmbeddingModal"));
export const SmartPolicyModal = dynamic(() => import("./SmartPolicyModal"));

// Layouts
export * from "./layouts";
