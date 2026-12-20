import type { MetadataRoute } from "next";
import { SITE_DESCRIPTION, SITE_NAME } from "@/lib/site-identity";
import { ANDROID_APP_PACKAGE, GOOGLE_PLAY_APP_URL } from "@/lib/pwa-install";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: SITE_NAME,
    short_name: SITE_NAME,
    description: SITE_DESCRIPTION,
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    orientation: "any",
    prefer_related_applications: Boolean(GOOGLE_PLAY_APP_URL),
    background_color: "#fbf7ff",
    theme_color: "#6b4ee6",
    lang: "es-AR",
    categories: ["education", "productivity"],
    icons: [
      { src: "/brand/docentetuc-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/docentetuc-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/brand/docentetuc-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Conseguir cargo", url: "/?section=cargo", icons: [{ src: "/brand/docentetuc-icon-192.png", sizes: "192x192" }] },
      { name: "Noticias", url: "/?section=noticias", icons: [{ src: "/brand/docentetuc-icon-192.png", sizes: "192x192" }] },
      { name: "Agenda", url: "/?section=agenda", icons: [{ src: "/brand/docentetuc-icon-192.png", sizes: "192x192" }] },
    ],
    ...(GOOGLE_PLAY_APP_URL ? { related_applications: [{ platform: "play", url: GOOGLE_PLAY_APP_URL, id: ANDROID_APP_PACKAGE }] } : {}),
  };
}
