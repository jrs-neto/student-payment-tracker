import assert from "node:assert/strict";
import test from "node:test";
import { OAuth2Client } from "google-auth-library";

import { gmailConnectionModel } from "../../src/models/gmailConnectionModel.js";
import { gmailConnectionService } from "../../src/services/gmailConnectionService.js";

const TEST_USER_ID = 42;
const TEST_REFRESH_TOKEN = "synthetic-refresh-token";
const TEST_EMAIL = "escola@example.test";

async function withEnvironment(run) {
  const names = [
    "JWT_SECRET",
    "GMAIL_OAUTH_CLIENT_ID",
    "GMAIL_OAUTH_CLIENT_SECRET",
    "GMAIL_OAUTH_REDIRECT_URI",
    "GMAIL_TOKEN_ENCRYPTION_KEY",
  ];

  const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));

  Object.assign(process.env, {
    JWT_SECRET: "synthetic-test-secret-with-more-than-32-characters",
    GMAIL_OAUTH_CLIENT_ID: "synthetic-client-id",
    GMAIL_OAUTH_CLIENT_SECRET: "synthetic-client-secret",
    GMAIL_OAUTH_REDIRECT_URI: "https://example.test/api/profile/gmail/callback",
    GMAIL_TOKEN_ENCRYPTION_KEY: "a".repeat(64),
  });

  try {
    await run();
  } finally {
    for (const name of names) {
      if (original[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = original[name];
      }
    }
  }
}

async function createAuthorizationFlow(t, userId = TEST_USER_ID) {
  let authorizationOptions;

  t.mock.method(gmailConnectionModel, "saveOAuthState", async () => undefined);

  t.mock.method(OAuth2Client.prototype, "generateAuthUrl", (options) => {
    authorizationOptions = options;
    return "https://accounts.google.test/oauth";
  });

  const url = await gmailConnectionService.startAuthorization(userId);

  return {
    url,
    state: authorizationOptions.state,
    options: authorizationOptions,
  };
}

function mockGoogleTokenResponse(t, tokens, payload = {}) {
  t.mock.method(OAuth2Client.prototype, "getToken", async () => ({ tokens }));

  t.mock.method(OAuth2Client.prototype, "verifyIdToken", async () => ({
    getPayload: () => ({
      email: TEST_EMAIL,
      email_verified: true,
      ...payload,
    }),
  }));
}

test("getConnection returns disconnected status without exposing credentials", async (t) => {
  await withEnvironment(async () => {
    t.mock.method(gmailConnectionModel, "findByUserId", async () => null);

    const result = await gmailConnectionService.getConnection(TEST_USER_ID);

    assert.deepEqual(result, {
      connected: false,
      gmail_email: null,
      created_at: null,
    });
  });
});

test("getConnection returns only safe connection information", async (t) => {
  await withEnvironment(async () => {
    t.mock.method(gmailConnectionModel, "findByUserId", async () => ({
      user_id: TEST_USER_ID,
      gmail_email: TEST_EMAIL,
      refresh_token_encrypted: "private-encrypted-token",
      created_at: "2026-12-07T10:00:00.000Z",
    }));

    const result = await gmailConnectionService.getConnection(TEST_USER_ID);

    assert.equal(result.connected, true);
    assert.equal(result.gmail_email, TEST_EMAIL);
    assert.equal("refresh_token_encrypted" in result, false);
    assert.equal("user_id" in result, false);
  });
});

test("invalid user IDs are rejected", async () => {
  await assert.rejects(gmailConnectionService.getConnection(0), (error) => error.status === 401);

  await assert.rejects(gmailConnectionService.startAuthorization("42"), (error) => error.status === 401);

  await assert.rejects(gmailConnectionService.disconnect(-1), (error) => error.status === 401);
});

test("startAuthorization creates a secure offline authorization request", async (t) => {
  await withEnvironment(async () => {
    const { url, options } = await createAuthorizationFlow(t);

    assert.equal(url, "https://accounts.google.test/oauth");
    assert.equal(options.access_type, "offline");
    assert.equal(options.prompt, "consent select_account");
    assert.equal(options.include_granted_scopes, true);
    assert.ok(options.scope.includes("openid"));
    assert.ok(options.scope.includes("email"));
    assert.ok(options.scope.includes("https://www.googleapis.com/auth/gmail.send"));
    assert.equal(typeof options.state, "string");
  });
});

test("tampered OAuth state is rejected without consuming a database state", async (t) => {
  await withEnvironment(async () => {
    let consumeCalls = 0;

    t.mock.method(gmailConnectionModel, "consumeOAuthState", async () => {
      consumeCalls += 1;
      return null;
    });

    await assert.rejects(
      gmailConnectionService.completeAuthorization({
        code: "synthetic-code",
        state: "invalid.state.signature",
      }),
      (error) => error.status === 400,
    );

    assert.equal(consumeCalls, 0);
  });
});

test("OAuth state cannot be consumed by another user", async (t) => {
  await withEnvironment(async () => {
    const { state } = await createAuthorizationFlow(t, TEST_USER_ID);

    t.mock.method(gmailConnectionModel, "consumeOAuthState", async () => ({
      user_id: TEST_USER_ID + 1,
      is_valid: true,
    }));

    await assert.rejects(
      gmailConnectionService.completeAuthorization({
        code: "synthetic-code",
        state,
      }),
      (error) => error.status === 400,
    );
  });
});

test("cancelled Google authorization returns a safe error", async (t) => {
  await withEnvironment(async () => {
    const { state } = await createAuthorizationFlow(t);

    t.mock.method(gmailConnectionModel, "consumeOAuthState", async () => ({
      user_id: TEST_USER_ID,
      is_valid: true,
    }));

    await assert.rejects(
      gmailConnectionService.completeAuthorization({
        state,
        providerError: "access_denied",
      }),
      (error) =>
        error.status === 400 &&
        error.isSafe === true &&
        error.message === "A autorização Gmail foi cancelada ou recusada.",
    );
  });
});

test("successful authorization stores an encrypted token and retrieves it correctly", async (t) => {
  await withEnvironment(async () => {
    const { state } = await createAuthorizationFlow(t);

    let savedConnection;

    t.mock.method(gmailConnectionModel, "consumeOAuthState", async () => ({
      user_id: TEST_USER_ID,
      is_valid: true,
    }));

    mockGoogleTokenResponse(t, {
      refresh_token: TEST_REFRESH_TOKEN,
      id_token: "synthetic-id-token",
      scope: "openid email https://www.googleapis.com/auth/gmail.send",
    });

    t.mock.method(gmailConnectionModel, "saveConnection", async (userId, gmailEmail, encryptedToken) => {
      savedConnection = {
        user_id: userId,
        gmail_email: gmailEmail,
        refresh_token_encrypted: encryptedToken,
        created_at: "2026-12-07T10:00:00.000Z",
      };

      return savedConnection;
    });

    const result = await gmailConnectionService.completeAuthorization({
      code: "synthetic-code",
      state,
    });

    assert.equal(result.connected, true);
    assert.equal(result.gmail_email, TEST_EMAIL);
    assert.equal(savedConnection.user_id, TEST_USER_ID);
    assert.notEqual(savedConnection.refresh_token_encrypted, TEST_REFRESH_TOKEN);
    assert.ok(savedConnection.refresh_token_encrypted.startsWith("v1."));

    t.mock.method(gmailConnectionModel, "findEncryptedRefreshTokenByUserId", async (userId) => {
      assert.equal(userId, TEST_USER_ID);
      return savedConnection.refresh_token_encrypted;
    });

    const recoveredToken = await gmailConnectionService.getRefreshToken(TEST_USER_ID);

    assert.equal(recoveredToken, TEST_REFRESH_TOKEN);
  });
});

test("missing refresh token does not overwrite an existing connection", async (t) => {
  await withEnvironment(async () => {
    const { state } = await createAuthorizationFlow(t);

    t.mock.method(gmailConnectionModel, "consumeOAuthState", async () => ({
      user_id: TEST_USER_ID,
      is_valid: true,
    }));

    mockGoogleTokenResponse(t, {
      id_token: "synthetic-id-token",
      scope: "openid email https://www.googleapis.com/auth/gmail.send",
    });

    let saveCalls = 0;

    t.mock.method(gmailConnectionModel, "saveConnection", async () => {
      saveCalls += 1;
    });

    await assert.rejects(
      gmailConnectionService.completeAuthorization({
        code: "synthetic-code",
        state,
      }),
      (error) => error.status === 400 && error.isSafe === true,
    );

    assert.equal(saveCalls, 0);
  });
});

test("authorization without Gmail send permission is rejected", async (t) => {
  await withEnvironment(async () => {
    const { state } = await createAuthorizationFlow(t);

    t.mock.method(gmailConnectionModel, "consumeOAuthState", async () => ({
      user_id: TEST_USER_ID,
      is_valid: true,
    }));

    mockGoogleTokenResponse(t, {
      refresh_token: TEST_REFRESH_TOKEN,
      id_token: "synthetic-id-token",
      scope: "openid email",
    });

    let saveCalls = 0;

    t.mock.method(gmailConnectionModel, "saveConnection", async () => {
      saveCalls += 1;
    });

    await assert.rejects(
      gmailConnectionService.completeAuthorization({
        code: "synthetic-code",
        state,
      }),
      (error) => error.status === 403,
    );

    assert.equal(saveCalls, 0);
  });
});

test("disconnect removes only the authenticated user's connection", async (t) => {
  await withEnvironment(async () => {
    let deletedUserId;

    t.mock.method(gmailConnectionModel, "deleteConnection", async (userId) => {
      deletedUserId = userId;
      return true;
    });

    await gmailConnectionService.disconnect(TEST_USER_ID);

    assert.equal(deletedUserId, TEST_USER_ID);
  });
});

test("tampered encrypted refresh token cannot be decrypted", async (t) => {
  await withEnvironment(async () => {
    t.mock.method(
      gmailConnectionModel,
      "findEncryptedRefreshTokenByUserId",
      async () => "v1.aW52YWxpZC1pdi5hYmNkZWZnaGlqa2xtbm9w.c2FtcGxlLXRhZw.YXR0YWNr",
    );

    await assert.rejects(
      gmailConnectionService.getRefreshToken(TEST_USER_ID),
      (error) => error.message === "Não foi possível recuperar a credencial Gmail armazenada.",
    );
  });
});
