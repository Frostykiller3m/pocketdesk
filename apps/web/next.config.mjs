/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@pocketdesk/core"],
  // Native Node DB driver: load at runtime instead of bundling.
  experimental: {
    serverComponentsExternalPackages: ["postgres", "@modelcontextprotocol/sdk"],
    instrumentationHook: true,
  },
  async headers() {
    return [
      {
        // Never kept in the HTTP cache (a signed-out lab computer shouldn't hold it either).
        source: "/manifest.webmanifest",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      // Lab mode: nothing from this site may be stored by the browser's HTTP cache.
      ...["__Host-pd-lab", "pd-lab"].map((key) => ({
        source: "/:path*",
        has: [{ type: "cookie", key }],
        headers: [{ key: "Cache-Control", value: "no-store" }],
      })),
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
