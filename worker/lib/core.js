const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export class ApiError extends Error {
  constructor(message, status = 400, code = null, detail = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export function validateSlug(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 100) {
    return false;
  }
  if (value === "." || value === "..") {
    return false;
  }
  return /^[A-Za-z0-9_.-]+$/u.test(value);
}

export function parseList(value) {
  if (typeof value !== "string") {
    return [];
  }
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
}

function base64UrlToBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function sessionKey(secret) {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters.");
  }
  return crypto.subtle.digest("SHA-256", textEncoder.encode(secret));
}

export function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function encryptSession(payload, secret) {
  const key = await crypto.subtle.importKey("raw", await sessionKey(secret), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    textEncoder.encode(JSON.stringify(payload)),
  );
  const sealed = new Uint8Array(iv.byteLength + ciphertext.byteLength);
  sealed.set(iv, 0);
  sealed.set(new Uint8Array(ciphertext), iv.byteLength);
  return bytesToBase64Url(sealed);
}

export async function decryptSession(sealed, secret) {
  try {
    if (typeof sealed !== "string" || sealed.length === 0) {
      return null;
    }
    const bytes = base64UrlToBytes(sealed);
    if (bytes.byteLength < 29) {
      return null;
    }
    const iv = bytes.slice(0, 12);
    const ciphertext = bytes.slice(12);
    const key = await crypto.subtle.importKey("raw", await sessionKey(secret), "AES-GCM", false, ["decrypt"]);
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    const payload = JSON.parse(textDecoder.decode(plaintext));
    if (!payload || typeof payload !== "object" || typeof payload.login !== "string" || typeof payload.token !== "string" || typeof payload.expiresAt !== "number") {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function isSessionValid(session, now = Date.now()) {
  return Boolean(session && typeof session.expiresAt === "number" && session.expiresAt > now);
}

export function isAllowedLogin(login, allowedLogins) {
  if (typeof login !== "string" || login.trim() === "" || typeof allowedLogins !== "string") {
    return false;
  }
  const candidate = login.trim().toLowerCase();
  return allowedLogins
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
    .includes(candidate);
}

export function validateBranchName(name) {
  if (typeof name !== "string" || name.length === 0 || name.length > 255 || name !== name.trim()) {
    return false;
  }
  if (/[\u0000-\u0020\u007f~^:?*[\\]/u.test(name)) {
    return false;
  }
  if (name.startsWith("-") || name.startsWith(".") || name.startsWith("/")) {
    return false;
  }
  if (name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) {
    return false;
  }
  if (name.includes("..") || name.includes("@{") || name.includes("//")) {
    return false;
  }
  return name.split("/").every((segment) => segment !== "" && !segment.startsWith(".") && !segment.endsWith(".lock"));
}

export function validateFilePath(path) {
  if (typeof path !== "string" || path.length === 0 || path.length > 400 || path !== path.trim()) {
    return false;
  }
  if (path.startsWith("/") || path.includes("\\") || /[\u0000-\u001f\u007f]/u.test(path)) {
    return false;
  }
  if (path.includes("//")) {
    return false;
  }
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export function parseCookies(header) {
  if (!header) {
    return {};
  }
  return Object.fromEntries(header.split(";").flatMap((part) => {
    const separator = part.indexOf("=");
    if (separator < 1) {
      return [];
    }
    const name = part.slice(0, separator).trim();
    const rawValue = part.slice(separator + 1).trim();
    try {
      return [[name, decodeURIComponent(rawValue)]];
    } catch {
      return [[name, rawValue]];
    }
  }));
}

export function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path || "/"}`];
  if (options.httpOnly !== false) {
    parts.push("HttpOnly");
  }
  if (options.secure) {
    parts.push("Secure");
  }
  parts.push(`SameSite=${options.sameSite || "Lax"}`);
  if (typeof options.maxAge === "number") {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  }
  return parts.join("; ");
}

export function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

export async function readJsonBody(request, limitBytes) {
  const contentLength = Number(request.headers.get("content-length") || "0");
  if (limitBytes && contentLength > limitBytes) {
    throw new ApiError("The request body is too large.", 413);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    throw new ApiError("The request body must be valid JSON.", 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError("The request body must be a JSON object.", 400);
  }
  return body;
}
