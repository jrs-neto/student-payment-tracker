import assert from "node:assert/strict";
import test from "node:test";

import { sendGmailMessageWithAttachment } from "../../src/services/gmailService.js";

const message = {
  recipient: "recipient@example.test",
  subject: "Receipt",
  text: "Attached.",
  attachment: Buffer.from("private PDF bytes"),
  filename: "recibo-000012.pdf",
};

async function withEnvironment(mockFetch, run) {
  const originalFetch = globalThis.fetch;
  const names = ["GMAIL_OAUTH_CLIENT_ID", "GMAIL_OAUTH_CLIENT_SECRET", "GMAIL_OAUTH_REFRESH_TOKEN"];
  const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  globalThis.fetch = mockFetch;
  for (const name of names) process.env[name] = "synthetic-test-value";
  try { await run(); } finally {
    globalThis.fetch = originalFetch;
    for (const name of names) original[name] === undefined ? delete process.env[name] : process.env[name] = original[name];
  }
}

test("invalid OAuth response JSON is classified as parsing failure", async () => {
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    await withEnvironment(async () => new Response("private OAuth response", { status: 200 }), async () => {
      await assert.rejects(sendGmailMessageWithAttachment(message), (error) => error.message === "Falha segura no envio do recibo por e-mail." && Boolean(error.cause));
    });
    const output = JSON.stringify(logs);
    assert.ok(output.includes("oauth_response_parse"));
    assert.ok(output.includes("200"));
    assert.ok(!output.includes("private OAuth response"));
  } finally { console.error = originalError; }
});

test("OAuth errors preserve safe diagnostics and hide provider details", async () => {
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    await withEnvironment(async () => Response.json({ error: "invalid_grant", error_description: "refresh-secret" }, { status: 400 }), async () => {
      await assert.rejects(sendGmailMessageWithAttachment(message), (error) => error.message === "Falha segura no envio do recibo por e-mail." && Boolean(error.cause));
    });
    const output = JSON.stringify(logs);
    assert.ok(output.includes("oauth_refresh"));
    assert.ok(output.includes("invalid_grant"));
    assert.ok(output.includes("400"));
    assert.ok(!output.includes("refresh-secret"));
    assert.ok(!output.includes("recipient@example.test"));
    assert.ok(!output.includes("private PDF bytes"));
  } finally { console.error = originalError; }
});

test("network and parse failures are classified without logging response content", async () => {
  for (const [mock, expectedStage] of [
    [async (_url, options) => { if (!options.headers?.Authorization) return Response.json({ access_token: "mock", expires_in: 3600 }); throw new Error("private network detail"); }, "gmail_api_request"],
    [async (_url, options) => { if (!options.headers?.Authorization) return Response.json({ access_token: "mock", expires_in: 3600 }); return new Response("private response body", { status: 200 }); }, "gmail_api_response"],
  ]) {
    const originalError = console.error;
    const logs = [];
    console.error = (...args) => logs.push(args);
    try {
      await withEnvironment(mock, async () => {
        await assert.rejects(sendGmailMessageWithAttachment(message), (error) => error.message === "Falha segura no envio do recibo por e-mail." && Boolean(error.cause));
      });
      const output = JSON.stringify(logs);
      assert.ok(output.includes(expectedStage));
      assert.ok(!output.includes("private network detail"));
      assert.ok(!output.includes("private response body"));
      assert.ok(!output.includes("recipient@example.test"));
      assert.ok(!output.includes("private PDF bytes"));
    } finally { console.error = originalError; }
  }
});
