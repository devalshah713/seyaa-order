import type { MetadataRoute } from "next";

// What Chrome reads when the portal is installed as an app on a phone: the
// name under the icon, the icon itself, and that it opens in its own window
// without the browser's address bar.
//
// There is deliberately no service worker and no offline copy. This is an
// office tool working on live stock and orders; a page served from a cache
// would show yesterday's figures as if they were today's.
//
// Served at /manifest.webmanifest, which the middleware lets through without
// a session: Chrome fetches it without the sign-in cookie.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Seyaa Solitaire",
    short_name: "Seyaa",
    description: "Memos, orders, stock and job cards for Seyaa Solitaire",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    // The dark theme's page colour, so the splash screen and the window frame
    // match the portal instead of flashing white.
    background_color: "#1A1815",
    theme_color: "#1A1815",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      // The horse drawn smaller on the same orange, so Android can cut it to a
      // circle or a rounded square without clipping it.
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
