import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// Private signing secret kept strictly in server memory / env (never exposed to frontend)
const SIGNING_SECRET =
  process.env.SESSION_SIGNING_SECRET && process.env.SESSION_SIGNING_SECRET.length >= 16
    ? process.env.SESSION_SIGNING_SECRET
    : crypto.randomBytes(32).toString('hex');

const STORAGE_ROOT = path.resolve(process.env.AVIRAJ_STORAGE_DIR || './private_storage');
export const PRINT_DOCS_DIR = path.join(STORAGE_ROOT, 'print_docs');
export const PAYMENT_PROOFS_DIR = path.join(STORAGE_ROOT, 'payment_proofs');
export const BUSINESS_QR_DIR = path.join(STORAGE_ROOT, 'business_qr');
export const PVC_EPHEMERAL_DIR = path.join(STORAGE_ROOT, 'pvc_ephemeral');
export const DIRECT_JOBS_DIR = path.join(STORAGE_ROOT, 'direct_jobs');
export const LIBRARY_DOCS_DIR = path.join(STORAGE_ROOT, 'important_library');
export const LIBRARY_BACKUPS_DIR = path.join(STORAGE_ROOT, 'library_backups');
export const ID_CARD_ASSETS_DIR = path.join(STORAGE_ROOT, 'id_cards');

for (const dir of [
  PRINT_DOCS_DIR,
  PAYMENT_PROOFS_DIR,
  BUSINESS_QR_DIR,
  PVC_EPHEMERAL_DIR,
  DIRECT_JOBS_DIR,
  LIBRARY_DOCS_DIR,
  LIBRARY_BACKUPS_DIR,
  ID_CARD_ASSETS_DIR,
]) {
  fs.mkdirSync(dir, { recursive: true });
}

export type AllowedMime = 'application/pdf' | 'image/jpeg' | 'image/png';

export function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hashPasswordScrypt(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPasswordScrypt(password: string, expectedHash: string, salt: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return timingSafeEqualStr(derived, expectedHash);
}

export function resolveSafePrivatePath(baseDir: string, relativePath: string): string {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, relativePath);
  if (!resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('INVALID_STORAGE_PATH');
  }
  return resolved;
}

export function writePrivateFile(baseDir: string, relativePath: string, bytes: Uint8Array | Buffer): string {
  const fullPath = resolveSafePrivatePath(baseDir, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, bytes);
  return fullPath;
}

export function readPrivateFile(baseDir: string, relativePath: string): Buffer {
  const fullPath = resolveSafePrivatePath(baseDir, relativePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error('PRIVATE_FILE_NOT_FOUND');
  }
  return fs.readFileSync(fullPath);
}

export function deletePrivateFileIfExists(baseDir: string, relativePath: string): void {
  try {
    const fullPath = resolveSafePrivatePath(baseDir, relativePath);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch {
    // ignore cleanup failures
  }
}

export function detectMagicBytesMime(bytes: Uint8Array, maxBytes: number): AllowedMime {
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new Error(`FILE_SIZE_INVALID_MAX_${Math.max(1, Math.round(maxBytes / (1024 * 1024)))}MB`);
  }
  if (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return 'application/pdf';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  throw new Error('INVALID_FILE_SIGNATURE_ONLY_PDF_JPG_PNG_ALLOWED');
}

function signPayload(payloadObj: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedPayload<T>(token: string): T {
  const parts = token.split('.');
  if (parts.length !== 2) throw new Error('INVALID_TOKEN_FORMAT');
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SIGNING_SECRET).update(encoded).digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) throw new Error('INVALID_TOKEN_SIGNATURE');
  const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T & { exp?: number };
  if (parsed.exp && Date.now() / 1000 > parsed.exp) {
    throw new Error('TOKEN_EXPIRED');
  }
  return parsed;
}

export type AuthRole = 'ADMIN' | 'SUPER_ADMIN' | 'CSC_OPERATOR' | 'CUSTOMER';

const ALLOWED_AUTH_ROLES: ReadonlySet<string> = new Set<AuthRole>([
  'ADMIN',
  'SUPER_ADMIN',
  'CSC_OPERATOR',
  'CUSTOMER',
]);

export function issueAdminSessionToken(adminName: string, role: AuthRole = 'ADMIN'): string {
  const safeRole: AuthRole = ALLOWED_AUTH_ROLES.has(role) ? role : 'CUSTOMER';
  return signPayload({
    typ: 'ADMIN_SESSION',
    name: adminName,
    role: safeRole,
    exp: Math.floor(Date.now() / 1000) + 8 * 60 * 60, // 8 hours
  });
}

export function verifyAdminSessionToken(token: string): { name: string; role: AuthRole } {
  const data = verifySignedPayload<{ typ: string; name: string; role?: string }>(token);
  if (data.typ !== 'ADMIN_SESSION') throw new Error('INVALID_ADMIN_SESSION');
  // Legacy tokens issued before explicit role claim default to ADMIN; explicit lower roles are NEVER elevated.
  const rawRole = data.role === undefined || data.role === '' ? 'ADMIN' : String(data.role).toUpperCase();
  if (!ALLOWED_AUTH_ROLES.has(rawRole)) {
    throw new Error('INVALID_SESSION_ROLE');
  }
  return { name: data.name, role: rawRole as AuthRole };
}

export function issueCustomerOrderToken(orderCode: string): { token: string; tokenHash: string } {
  const token = signPayload({
    typ: 'CUSTOMER_ORDER',
    orderCode,
    nonce: crypto.randomUUID(),
    exp: Math.floor(Date.now() / 1000) + 24 * 60 * 60,
  });
  return { token, tokenHash: sha256Hex(token) };
}

export function verifyCustomerOrderToken(token: string, expectedOrderCode: string): string {
  const data = verifySignedPayload<{ typ: string; orderCode: string }>(token);
  if (data.typ !== 'CUSTOMER_ORDER' || data.orderCode !== expectedOrderCode) {
    throw new Error('CUSTOMER_ORDER_FORBIDDEN');
  }
  return sha256Hex(token);
}

export type AssetTokenKind =
  | 'SCREENSHOT'
  | 'PRINT_PDF'
  | 'AGENT_PDF'
  | 'AGENT_PVC_PDF'
  | 'AGENT_DIRECT_PDF'
  | 'LIBRARY_DOC_VIEW'
  | 'LIBRARY_DOC_DOWNLOAD';

export function issueShortLivedAssetToken(params: {
  kind: AssetTokenKind;
  orderId: number;
  actor: string;
}): string {
  return signPayload({
    typ: 'ASSET_ACCESS',
    kind: params.kind,
    orderId: params.orderId,
    actor: params.actor,
    exp: Math.floor(Date.now() / 1000) + 120, // 120 seconds
  });
}

export function verifyShortLivedAssetToken(token: string): {
  kind: AssetTokenKind;
  orderId: number;
  actor: string;
} {
  const data = verifySignedPayload<{
    typ: string;
    kind: AssetTokenKind;
    orderId: number;
    actor: string;
  }>(token);
  if (data.typ !== 'ASSET_ACCESS') throw new Error('INVALID_ASSET_TOKEN');
  return { kind: data.kind, orderId: data.orderId, actor: data.actor };
}

// Simple in-memory upload rate limiter (max 30 uploads per 10 minutes per IP)
const rateBuckets = new Map<string, number[]>();

export function checkUploadRateLimit(ip: string, maxRequests = 30, windowMs = 10 * 60 * 1000): boolean {
  const now = Date.now();
  const prev = (rateBuckets.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (prev.length >= maxRequests) {
    rateBuckets.set(ip, prev);
    return false;
  }
  prev.push(now);
  rateBuckets.set(ip, prev);
  return true;
}
