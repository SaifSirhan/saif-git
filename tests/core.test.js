import assert from "node:assert/strict";
import test from "node:test";

import {
  decryptSession,
  encryptSession,
  isAllowedLogin,
  isSessionValid,
  parseCookies,
  parseList,
  serializeCookie,
  validateBranchName,
  validateFilePath,
  validateSlug,
} from "../worker/lib/core.js";

test("validateSlug accepts GitHub owner and repository names", () => {
  assert.equal(validateSlug("SaifSirhan"), true);
  assert.equal(validateSlug("company-records"), true);
  assert.equal(validateSlug("saif.git"), true);
  for (const value of ["", "..", "/", "a/b", "bad name", "ünïcode", "x".repeat(101)]) {
    assert.equal(validateSlug(value), false, JSON.stringify(value));
  }
});

test("parseList splits and trims environment lists", () => {
  assert.deepEqual(parseList(" SaifSirhan/a, SaifSirhan/b ,, "), ["SaifSirhan/a", "SaifSirhan/b"]);
  assert.deepEqual(parseList(undefined), []);
});

test("isAllowedLogin matches configured GitHub logins case-insensitively", () => {
  assert.equal(isAllowedLogin("SaifSirhan", "saifsirhan, partner"), true);
  assert.equal(isAllowedLogin("partner", " SaifSirhan , partner "), true);
  assert.equal(isAllowedLogin("someone-else", "SaifSirhan,partner"), false);
  assert.equal(isAllowedLogin("", "SaifSirhan,partner"), false);
});

test("validateBranchName accepts normal feature branches", () => {
  assert.equal(validateBranchName("main"), true);
  assert.equal(validateBranchName("feature/repo-shell"), true);
  assert.equal(validateBranchName("fix/oauth_callback"), true);
});

test("validateBranchName rejects unsafe Git ref names", () => {
  for (const name of ["", " bad", "bad name", "bad..name", "bad~name", "bad^name", "bad:name", "bad?name", "bad*name", "bad[name", "bad\\name", "/leading", "trailing/", "double//slash", "-leading", "name.lock", "name@{1}"]) {
    assert.equal(validateBranchName(name), false, name);
  }
});

test("validateFilePath accepts repository-relative text paths", () => {
  assert.equal(validateFilePath("README.md"), true);
  assert.equal(validateFilePath("data/companies/cedar-coast.json"), true);
  assert.equal(validateFilePath("docs/My File.md"), true);
});

test("validateFilePath rejects absolute, traversal, and control-character paths", () => {
  for (const path of ["", "/etc/passwd", "../secret", "data/../../secret", "data\\file.json", "data//file.json", "data/line\nbreak.json", "data/./file.json"]) {
    assert.equal(validateFilePath(path), false, JSON.stringify(path));
  }
});

test("session encryption round-trips without exposing the token", async () => {
  const secret = "a".repeat(32);
  const payload = {
    login: "SaifSirhan",
    avatarUrl: "https://example.test/avatar.png",
    token: "github-token-value",
    expiresAt: Date.now() + 60_000,
  };

  const sealed = await encryptSession(payload, secret);
  assert.equal(sealed.includes("github-token-value"), false);

  const opened = await decryptSession(sealed, secret);
  assert.deepEqual(opened, payload);
});

test("session decryption rejects tampering and wrong secrets", async () => {
  const secret = "b".repeat(32);
  const sealed = await encryptSession({
    login: "SaifSirhan",
    avatarUrl: "",
    token: "token",
    expiresAt: Date.now() + 60_000,
  }, secret);

  assert.equal(await decryptSession(`${sealed}x`, secret), null);
  assert.equal(await decryptSession(sealed, "c".repeat(32)), null);
});

test("isSessionValid rejects missing and expired sessions", () => {
  const now = 1_700_000_000_000;
  assert.equal(isSessionValid({ expiresAt: now + 1 }, now), true);
  assert.equal(isSessionValid({ expiresAt: now }, now), false);
  assert.equal(isSessionValid({ expiresAt: now - 1 }, now), false);
  assert.equal(isSessionValid(null, now), false);
});

test("parseCookies reads encoded cookie values", () => {
  assert.deepEqual(parseCookies("sg_session=abc%2Fdef; theme=dark"), {
    sg_session: "abc/def",
    theme: "dark",
  });
  assert.deepEqual(parseCookies(""), {});
});

test("serializeCookie emits secure session attributes and expiry", () => {
  assert.equal(
    serializeCookie("sg_session", "value", { maxAge: 60, secure: true }),
    "sg_session=value; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=60",
  );
  assert.equal(
    serializeCookie("sg_oauth_state", "state", { maxAge: 600, secure: false }),
    "sg_oauth_state=state; Path=/; HttpOnly; SameSite=Lax; Max-Age=600",
  );
});
