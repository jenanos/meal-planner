import type { MetadataRoute } from "next";

// Web app manifest: lets Android/Chrome install Butta as a real standalone
// app (no browser bar with title + URL at the top). Without a manifest,
// Chrome opens a home-screen shortcut in a minimal browser window.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Butta – Måltidsplanlegger",
    short_name: "Butta",
    description: "Ukesplan, handleliste og oppskrifter",
    lang: "nb",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#FCF8F3",
    theme_color: "#F1E6DA",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
