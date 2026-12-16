// Security headers for every response (see next.config.js). Next.js inlines
// small scripts for hydration and the page sets its colour theme before
// paint, so scripts allow 'unsafe-inline' from our own origin only; no other
// script origins, no plugins, no framing, forms post only to us.
export function securityHeaders({ supabaseUrl = "", dev = false } = {}) {
  const supa = supabaseUrl ? new URL(supabaseUrl).origin : "https://*.supabase.co";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    // Profile pictures come from the Google account.
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    `connect-src 'self' ${supa} ${supa.replace(/^https/, "wss")}`,
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
  return [
    { key: "Content-Security-Policy", value: csp },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  ];
}
