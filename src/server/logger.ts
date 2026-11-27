/** Structured logs (Section 3.1 observability). Never log secrets or personal data. */
import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: "bizmaster-os" },
  redact: {
    paths: [
      "*.password",
      "*.passwordHash",
      "*.secret",
      "*.code",
      "*.token",
      "req.headers.cookie",
      "req.headers.authorization",
    ],
    censor: "•••",
  },
});
