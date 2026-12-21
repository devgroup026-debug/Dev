import type { MetadataRoute } from "next";

// Powers "Add to Home Screen" on Android/iOS — no Play Store/App Store listing
// involved, just a home-screen icon + standalone launch, backed by this file
// (Next.js auto-serves it and links it into every page's <head>).
// "tabbed" (Chrome's tabbed app mode) is newer than Next's Manifest type, so it is added
// on top of it here. Browsers that don't know it fall back to "standalone".
type TabbedManifest = Omit<MetadataRoute.Manifest, "display_override"> & {
  display_override?: ("tabbed" | "standalone" | "minimal-ui" | "browser" | "fullscreen" | "window-controls-overlay")[];
  tab_strip?: { new_tab_button?: { url: string } };
};

export default function manifest(): TabbedManifest {
  return {
    name: "Dev OMS",
    short_name: "Dev OMS",
    description: "Dev OMS Internal Order & Inventory Management System",
    start_url: "/dashboard",
    display: "standalone",
    // Installed app gets a Chrome-like tab strip (several pages in one window).
    display_override: ["tabbed", "standalone"],
    tab_strip: { new_tab_button: { url: "/dashboard" } },
    background_color: "#0f172a",
    theme_color: "#0f172a",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ]
  };
}
