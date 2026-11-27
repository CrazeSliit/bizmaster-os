/**
 * Auth.js v5 wiring (BUILD_PROMPT 3.1 / 11.4). Auth.js handles the identity
 * providers and the signed JWT cookie; the cookie carries only our server-side
 * session id (`sid`). Every decision — lockout, invite-only, domain, 2FA,
 * timeouts, revocation — is made by src/server/services/auth.ts.
 */
import NextAuth, { CredentialsSignin } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { headers } from "next/headers";
import { z } from "zod";
import { prisma } from "@/server/db";
import { DomainError, RateLimitedError } from "@/server/errors";
import {
  SESSION_ABSOLUTE_MS,
  authenticateGoogle,
  authenticatePassword,
  createSession,
  normalizeEmail,
  type RequestMeta,
} from "@/server/services/auth";

declare module "next-auth" {
  interface Session {
    sid?: string;
  }
}

class InvalidLogin extends CredentialsSignin {
  override code = "invalid";
}
class LockedLogin extends CredentialsSignin {
  override code = "locked";
}

export async function requestMeta(): Promise<RequestMeta> {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return { ip: forwarded || h.get("x-real-ip") || null, userAgent: h.get("user-agent") };
}

export const googleEnabled = !!(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);

const credentialsInput = z.object({ email: z.string().email(), password: z.string().min(1).max(256) });

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  session: { strategy: "jwt", maxAge: SESSION_ABSOLUTE_MS / 1000 },
  pages: { signIn: "/login", error: "/login" },
  providers: [
    ...(googleEnabled
      ? [
          Google({
            authorization: {
              params: { prompt: "select_account", hd: process.env.GOOGLE_WORKSPACE_DOMAIN },
            },
          }),
        ]
      : []),
    Credentials({
      credentials: { email: {}, password: {} },
      async authorize(raw) {
        const parsed = credentialsInput.safeParse(raw);
        if (!parsed.success) throw new InvalidLogin();
        try {
          const id = await authenticatePassword(parsed.data.email, parsed.data.password, await requestMeta());
          return { id, email: normalizeEmail(parsed.data.email) };
        } catch (e) {
          if (e instanceof RateLimitedError) throw new LockedLogin();
          if (e instanceof DomainError) throw new InvalidLogin();
          throw e;
        }
      },
    }),
  ],
  callbacks: {
    async signIn({ account, profile }) {
      if (account?.provider !== "google") return true;
      const id = await authenticateGoogle(
        {
          email: String(profile?.email ?? ""),
          sub: String(profile?.sub ?? ""),
          emailVerified: profile?.email_verified === true,
          hostedDomain: typeof profile?.hd === "string" ? profile.hd : null,
        },
        await requestMeta(),
      );
      return id ? true : "/login?error=google";
    },
    async jwt({ token, user, account }) {
      // Only on sign-in: open the server-side session; afterwards the token is just a pointer.
      if (account && user) {
        let userId = user.id;
        if (account.provider === "google") {
          const row = await prisma.user.findUnique({
            where: { email: normalizeEmail(String(user.email ?? "")) },
            select: { id: true },
          });
          userId = row?.id;
        }
        if (!userId) return null;
        token.sid = await createSession(
          userId,
          account.provider === "google" ? "google" : "password",
          await requestMeta(),
        );
        token.sub = userId;
        delete token.picture;
      }
      return token;
    },
    async session({ session, token }) {
      session.sid = typeof token.sid === "string" ? token.sid : undefined;
      return session;
    },
  },
});
