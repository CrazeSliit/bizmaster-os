import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Content-Security-Policy (11.4 OWASP ASVS L2 baseline). No third-party
 * origins: fonts are self-hosted (E-02), the QR code is an inline data: image.
 * `'unsafe-inline'` for scripts is required by Next.js hydration without
 * nonces; nonce-based CSP is tracked for the M10 hardening pass.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "form-action 'self' https://accounts.google.com",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

const nextConfig: NextConfig = {
  // Self-contained server build for the Docker image (Section 3.1 deploy). Enabled by the Dockerfile only:
  // locally, Windows cannot create the pnpm symlinks standalone output copies (DECISIONS.md E-23).
  output: process.env.NEXT_OUTPUT_STANDALONE === "1" ? "standalone" : undefined,
  // E2E builds to .next-e2e (`pnpm build:e2e`) so a running `pnpm dev` (.next) never clobbers it.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  poweredByHeader: false,
  reactStrictMode: true,
  // `forbidden()` renders app/forbidden.tsx with HTTP 403 (no-permission state, rule 17.9).
  experimental: { authInterrupts: true },
  serverExternalPackages: ["@node-rs/argon2", "pg-boss"],
  // src/pdf/brand.tsx reads the Inter .woff files by path at runtime, which file tracing can't see (E-34).
  outputFileTracingIncludes: { "/**/*": ["./node_modules/@fontsource/inter/files/inter-latin-{400,600,700}-normal.woff", "./node_modules/@fontsource/inter/files/inter-latin-400-italic.woff"] },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
          ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
        ],
      },
    ];
  },
};

export default nextConfig;
