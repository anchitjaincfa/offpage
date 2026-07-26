import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // postgres.js is a pure-JS driver but must stay out of the client bundle and
  // must not be bundled into the server build (it uses dynamic requires).
  serverExternalPackages: ["postgres"],
};

export default nextConfig;
