import type { MetadataRoute } from "next";

// Next's type for share_target.params is wrong (the spec uses an object), so it's added untyped.
const shareTarget = {
  share_target: {
    action: "/new",
    method: "GET",
    params: { url: "repo", text: "text", title: "title" },
  },
} as object;

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Pocketdesk",
    short_name: "Pocketdesk",
    description: "Your workspace, on any computer. Leaves nothing behind.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#fafafa",
    theme_color: "#18181b",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      {
        name: "New workspace",
        url: "/new",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }],
      },
      {
        name: "Resume last",
        url: "/resume",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }],
      },
    ],
    // Share a GitHub link to Pocketdesk -> /new?repo=<url>&text=<text>
    ...shareTarget,
  };
}
