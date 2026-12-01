import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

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
  // Only a PDF the page made itself, for the print dialog (E-70, src/components/shared/print-pdf.ts).
  "frame-src 'self' blob:",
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
  // Bundled rather than traced: the trace misses packages that are only imported through a subpath, and then
  // the S3 client can't load on a serverless host (E-72).
  transpilePackages: ["@aws-sdk/client-s3"],
  // The PDF library has to stay external (Next's own list), and loads two things the trace can't see: pdfkit's
  // default font, by a computed require, and @react-pdf/hyphenate, by a subpath import. Without them every PDF
  // answers 500 on Netlify (E-72; `pnpm pdf:trace` checks a build). Our fonts and artwork are embedded (E-58).
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/.pnpm/pdfkit@*/node_modules/pdfkit/js/standard-fonts/**/*.cjs",
      // Through pnpm's hoisted folder, which Node searches for both the package and what it imports in turn.
      "./node_modules/.pnpm/node_modules/@react-pdf/hyphenate/{package.json,lib/index.js,lib/en-us.js}",
      "./node_modules/.pnpm/node_modules/hyphen/{package.json,patterns/en-us.js}",
    ],
  },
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

export default function config(phase: string): NextConfig {
  // `next build` with NODE_ENV=development (e.g. `.env.example` copied into a host's environment variables)
  // mixes React's development build into the production bundle, and every page then fails to prerender with
  // "Cannot read properties of null (reading 'useContext')". Stop with the cause instead (DECISIONS.md E-57).
  if (phase === PHASE_PRODUCTION_BUILD && process.env.NODE_ENV !== "production") {
    throw new Error(
      `NODE_ENV is "${process.env.NODE_ENV}" during \`next build\`. Remove NODE_ENV from the host's environment ` +
        "variables (Netlify: Site configuration → Environment variables) — Next.js sets it to production itself.",
    );
  }
  return nextConfig;
}
