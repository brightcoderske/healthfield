import { createHash, randomBytes } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import { authSessions, pushDevices, staffPermissions, users } from "../../db/schema";
import { normalizeStaffPermissions, type StaffPermission } from "../../lib/staff-permissions";
import { getDb } from "./db";
import { getSharedCache } from "./redis";

export type Role = "CUSTOMER" | "STAFF" | "ADMIN" | "SUPER_ADMIN";
export type Session = { userId: number; email: string; firstName: string; role: Role; forcePasswordChange: boolean; homeBranchId: number | null; permissions: StaffPermission[] };
export type ResetPayload = { userId: number; email: string; purpose: "password-reset" };

function secret() {
  const value = process.env.AUTH_SECRET;
  if (!value || value.length < 32) throw new Error("AUTH_SECRET must contain at least 32 characters.");
  return new TextEncoder().encode(value);
}

const sessionTokenPrefix = "hfs_";
/** Longest a signed-in session is trusted without asking the database again. */
const SESSION_CACHE_SECONDS = 30;
/** Switches only this feature off (it is the security-sensitive one) without touching the rest of Redis. */
const sessionCacheEnabled = () => process.env.REDIS_SESSION_CACHE !== "false";
export const sessionTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
// MySQL hosts running with explicit_defaults_for_timestamp=OFF turn a nullable
// TIMESTAMP into NOT NULL DEFAULT '0000-00-00 00:00:00', which the driver reads
// back as an Invalid Date. Treat that zero value as "never set".
export const hasStoredTimestamp = (value: Date | null) => value instanceof Date && !Number.isNaN(value.getTime());

/** A customer stays signed in for 30 days in the installed app; browsers, which may be shared, keep the short time. */
export const sessionHours = (role: Role, installedApp = false) => (role === "CUSTOMER" ? (installedApp ? 30 * 24 : 8) : 12);

export async function createSessionToken(session: Session, installedApp = false) {
  const now = Date.now();
  const lifetimeMs = 60 * 60 * 1000 * sessionHours(session.role, installedApp);
  const token = `${sessionTokenPrefix}${randomBytes(32).toString("base64url")}`;
  const db = getDb();
  await db.delete(authSessions).where(lt(authSessions.expiresAtMs, now));
  await db.insert(authSessions).values({
    userId: session.userId,
    tokenHash: sessionTokenHash(token),
    expiresAt: new Date(now + lifetimeMs),
    expiresAtMs: now + lifetimeMs,
    revokedAt: null,
  });
  return token;
}

export async function createUploadToken(session: Session) {
  return new SignJWT(session)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("5m")
    .setIssuer("healthfield-pharmacy")
    .setAudience("healthfield-upload")
    .sign(secret());
}

export async function createPasswordResetToken(user: { userId: number; email: string }) {
  return new SignJWT({ userId: user.userId, email: user.email, purpose: "password-reset" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .setIssuer("healthfield-pharmacy")
    .setAudience("healthfield-reset")
    .sign(secret());
}

export async function verifyPasswordResetToken(token: string): Promise<ResetPayload | null> {
  try {
    const { payload } = await jwtVerify(token, secret(), {
      issuer: "healthfield-pharmacy",
      audience: "healthfield-reset",
    });
    if (payload.purpose !== "password-reset" || typeof payload.userId !== "number" || typeof payload.email !== "string") return null;
    return { userId: payload.userId, email: payload.email, purpose: "password-reset" };
  } catch {
    return null;
  }
}

export async function requestSession(request: Request, allowUploadToken = false): Promise<Session | null> {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice(7);
  if (token.startsWith(sessionTokenPrefix)) {
    // A session is looked up on every signed-in request, which is a join across three tables.
    // A valid one is remembered for thirty seconds, keyed by a hash of the token (never the
    // token itself) and by a version that is moved whenever anyone's access could have
    // changed (see changesSessions), so signing out, suspending an account or editing
    // permissions takes effect on the next request rather than thirty seconds later. Only
    // sessions that passed every check are kept; a refusal is always worked out afresh.
    const cache = getSharedCache();
    const remember = sessionCacheEnabled() && cache.status !== "disabled";
    const cacheKey = remember ? `session:${await cache.version("sessions")}:${sessionTokenHash(token)}` : "";
    if (remember) {
      const hit = await cache.get(cacheKey);
      if (hit) {
        try {
          const kept = JSON.parse(hit) as { session: Session; expiresAtMs: number };
          // Never outlives the session's own expiry, whatever the cache says.
          if (kept.session && typeof kept.expiresAtMs === "number" && Date.now() < kept.expiresAtMs) return kept.session;
        } catch { /* an unreadable entry is the same as none */ }
      }
    }
    try {
      const [session] = await getDb().select({
        expiresAtMs: authSessions.expiresAtMs,
        userId: users.id,
        email: users.email,
        firstName: users.firstName,
        role: users.role,
        forcePasswordChange: users.forcePasswordChange,
        homeBranchId: users.homeBranchId,
        revokedAt: authSessions.revokedAt,
        deletedAt: users.deletedAt,
      }).from(authSessions).innerJoin(users, eq(authSessions.userId, users.id)).where(and(
        eq(authSessions.tokenHash, sessionTokenHash(token)),
        gt(authSessions.expiresAtMs, Date.now()),
        eq(users.isActive, true),
      )).limit(1);
      if (!session || hasStoredTimestamp(session.revokedAt) || hasStoredTimestamp(session.deletedAt)) {
        console.error("[auth.session] rejected", { reason: "opaque_session_invalid" });
        return null;
      }
      const permissionRows = session.role === "STAFF" ? await getDb().select({ permission: staffPermissions.permission }).from(staffPermissions).where(eq(staffPermissions.userId, session.userId)) : [];
      // Only what a session is made of: the revoked/deleted columns were there for the checks above,
      // and dates do not survive being stored as JSON, so a cached session and a fresh one must match.
      const resolved: Session = {
        userId: session.userId,
        email: session.email,
        firstName: session.firstName,
        role: session.role,
        forcePasswordChange: session.forcePasswordChange,
        homeBranchId: session.homeBranchId,
        permissions: normalizeStaffPermissions(permissionRows.map((row) => row.permission)),
      };
      if (remember) await cache.set(cacheKey, JSON.stringify({ session: resolved, expiresAtMs: session.expiresAtMs }), SESSION_CACHE_SECONDS);
      return resolved;
    } catch (error) {
      console.error("[auth.session] rejected", { reason: "opaque_session_database_error", code: error && typeof error === "object" && "code" in error ? String(error.code) : undefined, name: error instanceof Error ? error.name : undefined });
      return null;
    }
  }
  if (!allowUploadToken) return null;
  try {
    const { payload } = await jwtVerify(token, secret(), {
      issuer: "healthfield-pharmacy",
      audience: "healthfield-upload",
      clockTolerance: 60,
    });
    if (typeof payload.userId !== "number" || typeof payload.email !== "string" || typeof payload.firstName !== "string" || !["CUSTOMER", "STAFF", "ADMIN", "SUPER_ADMIN"].includes(String(payload.role)) || typeof payload.forcePasswordChange !== "boolean" || !(payload.homeBranchId === null || typeof payload.homeBranchId === "number")) return null;
    return { ...(payload as unknown as Omit<Session, "permissions">), permissions: normalizeStaffPermissions(Array.isArray(payload.permissions) ? payload.permissions.filter((value): value is string => typeof value === "string") : []) };
  } catch {
    return null;
  }
}

export async function revokeSession(request: Request) {
  const header = request.headers.get("authorization");
  if (!header?.startsWith(`Bearer ${sessionTokenPrefix}`)) return;
  const tokenHash = sessionTokenHash(header.slice(7));
  await getDb().update(authSessions).set({ revokedAt: new Date() }).where(and(
    eq(authSessions.tokenHash, tokenHash),
    isNull(authSessions.revokedAt),
  ));
  // Signing out also stops the notifications on that phone. After the session has ended, so that a phone being
  // registered at this very moment is either removed here or notices it itself (push.ts).
  await getDb().delete(pushDevices).where(eq(pushDevices.sessionHash, tokenHash));
}

export async function revokeUserSessions(userId: number) {
  await getDb().delete(pushDevices).where(eq(pushDevices.userId, userId));
  await getDb().update(authSessions).set({ revokedAt: new Date() }).where(and(
    eq(authSessions.userId, userId),
    isNull(authSessions.revokedAt),
  ));
}

export async function requireSession(request: Request, roles?: Role[], allowUploadToken = false) {
  const session = await requestSession(request, allowUploadToken);
  if (!session) return { response: Response.json({ error: "Authentication required." }, { status: 401 }) } as const;
  if (roles && !roles.includes(session.role)) return { response: Response.json({ error: "Access denied." }, { status: 403 }) } as const;
  return { session } as const;
}
