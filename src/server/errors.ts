/**
 * Typed domain errors. Route handlers / server actions map these to HTTP
 * status codes and user-facing messages; services never return raw Prisma errors.
 */

export class DomainError extends Error {
  readonly status: number = 400;
  readonly code: string = "domain_error";
}

/** Not allowed by role, scope or field policy (P-5). HTTP 403. */
export class ForbiddenError extends DomainError {
  override readonly status = 403;
  override readonly code = "forbidden";
  constructor(message = "You do not have access to this.") {
    super(message);
  }
}

/** Not signed in, session expired or revoked. HTTP 401. */
export class UnauthenticatedError extends DomainError {
  override readonly status = 401;
  override readonly code = "unauthenticated";
  constructor(message = "Please sign in again.") {
    super(message);
  }
}

/** 2FA is not set up / not verified for this session (SEC-S1). HTTP 401. */
export class TwoFactorRequiredError extends DomainError {
  override readonly status = 401;
  override readonly code = "two_factor_required";
  constructor(message = "Two-factor verification is required.") {
    super(message);
  }
}

/** Money/salary/contract/role/export action needs a fresh TOTP (5.6, 11.4). HTTP 401. */
export class StepUpRequiredError extends DomainError {
  override readonly status = 401;
  override readonly code = "step_up_required";
  constructor(message = "Confirm with your authenticator code to continue.") {
    super(message);
  }
}

/** Optimistic-lock conflict (3.3). HTTP 409. */
export class ConflictError extends DomainError {
  override readonly status = 409;
  override readonly code = "conflict";
  constructor(message = "This record was changed by someone else. Reload and try again.") {
    super(message);
  }
}

/** Business-rule or input violation. HTTP 422. */
export class ValidationError extends DomainError {
  override readonly status = 422;
  override readonly code = "validation";
  constructor(
    message: string,
    readonly fieldErrors: Record<string, string> = {},
  ) {
    super(message);
  }
}

export class NotFoundError extends DomainError {
  override readonly status = 404;
  override readonly code = "not_found";
  constructor(message = "Not found.") {
    super(message);
  }
}

/** The file store could not be reached or is not set up (E-71). HTTP 503. */
export class StorageError extends DomainError {
  override readonly status = 503;
  override readonly code = "storage";
}

/** Too many attempts (11.4 rate limiting / lockout). HTTP 429. */
export class RateLimitedError extends DomainError {
  override readonly status = 429;
  override readonly code = "rate_limited";
}
