import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // exceljs pulls in Node built-ins; keep it out of the bundler on the server.
  serverExternalPackages: ["exceljs"],
  // A lockfile higher up the tree makes Next guess the wrong workspace root.
  outputFileTracingRoot: path.join(import.meta.dirname, "."),
};

export default nextConfig;
