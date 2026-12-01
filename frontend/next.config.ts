import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@paritypilot/protocol", "@paritypilot/domain"],
  experimental: {
    extensionAlias: {
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    },
  },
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
