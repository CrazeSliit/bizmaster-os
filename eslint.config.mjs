import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({ baseDirectory: __dirname });

/** Rule 17.8: UI uses only design tokens from Section 4 — no hard-coded hex values in components. */
const HEX = "/#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?([0-9a-fA-F]{2})?\\b/";
const noHardCodedHex = {
  "no-restricted-syntax": [
    "error",
    {
      selector: `Literal[value=${HEX}]`,
      message: "Use a design token (bg-primary, text-muted-foreground, var(--token)) instead of a hex colour.",
    },
    {
      selector: `TemplateElement[value.raw=${HEX}]`,
      message: "Use a design token (bg-primary, text-muted-foreground, var(--token)) instead of a hex colour.",
    },
  ],
};

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["src/components/**/*.{ts,tsx}", "src/app/**/*.{ts,tsx}"],
    // Root layout declares the browser theme-color meta, which needs literal colours.
    ignores: ["src/app/layout.tsx"],
    rules: noHardCodedHex,
  },
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      ".next-e2e/**",
      ".pgdata/**",
      "out/**",
      "build/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      "next-env.d.ts",
      // Base64 PDF fonts and artwork (scripts/pdf-assets.ts).
      "src/pdf/assets.generated.ts",
    ],
  },
];

export default eslintConfig;
