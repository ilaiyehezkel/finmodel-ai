/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  async headers() {
    const { securityHeaders } = await import("./lib/securityHeaders.js");
    return [{
      source: "/:path*",
      headers: securityHeaders({ supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL, dev: process.env.NODE_ENV !== "production" }),
    }];
  },
};
module.exports = nextConfig;
