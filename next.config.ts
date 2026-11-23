import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // Let devices on the local network (http://192.168.x.x:3000) use the dev
  // server: without this, its scripts are blocked there and the page never
  // fully starts (e.g. outlet logos stay as placeholder letters).
  allowedDevOrigins: ["192.168.*.*"],
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
