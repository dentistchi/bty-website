import type { MetadataRoute } from "next";
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/", name: "BTY", short_name: "BTY", description: "Better Than Yesterday",
    start_url: "/start", scope: "/", display: "standalone", background_color: "#0B1F3A", theme_color: "#0B1F3A",
    icons: [{ src: "/icons/bty-192.png", sizes: "192x192", type: "image/png", purpose: "any" }, { src: "/icons/bty-512.png", sizes: "512x512", type: "image/png", purpose: "any" }],
  };
}
