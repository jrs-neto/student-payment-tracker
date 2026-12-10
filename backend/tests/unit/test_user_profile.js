import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { userProfileModel } from "../../src/models/userProfileModel.js";
import { userProfileService } from "../../src/services/userProfileService.js";
import { userProfileController } from "../../src/controllers/userProfileController.js";
import { readOnlyDemoMiddleware } from "../../src/middlewares/readOnlyDemoMiddleware.js";

async function withProfileDoubles(overrides, run) {
  const original = { ...userProfileModel };
  Object.assign(userProfileModel, overrides);
  try {
    await run();
  } finally {
    Object.assign(userProfileModel, original);
  }
}

test("perfil autenticado sempre usa o id do usuário e não devolve bytes da foto", async () => {
  let requestedUserId;
  await withProfileDoubles({
    findByUserId: async (userId) => {
      requestedUserId = userId;
      return { professional_name: "Nome Profissional", tax_document: null, phone: null, city: null, institution_name: "Colégio Aurora", has_avatar: true, avatar_data: Buffer.from("private") };
    },
  }, async () => {
    let body;
    await userProfileController.get({ user: { id: 27 } }, {
      status() { return this; },
      json(value) { body = value; return this; },
    }, (error) => { throw error; });
    assert.equal(requestedUserId, 27);
    assert.equal(body.professional_name, "Nome Profissional");
    assert.equal(body.institution_name, "Colégio Aurora");
    assert.equal(body.has_avatar, true);
    assert.equal(body.avatar_url, "/api/profile/avatar");
    assert.equal(Object.hasOwn(body, "avatar_data"), false);
  });
});

test("perfil valida CPF/CNPJ e rejeita user_id ou campos não permitidos", async () => {
  let saved;
  await withProfileDoubles({
    updateFields: async (userId, patch) => {
      saved = { userId, patch };
      return { ...patch, has_avatar: false };
    },
  }, async () => {
    await userProfileService.updateProfile(8, {
      professional_name: "  Nome Completo  ", tax_document: "529.982.247-25", phone: "  " , city: "São Paulo", institution_name: "  Escola Central  ",
    });
    assert.deepEqual(saved, {
      userId: 8,
      patch: { professional_name: "Nome Completo", tax_document: "529.982.247-25", phone: null, city: "São Paulo", institution_name: "Escola Central" },
    });
    await assert.rejects(userProfileService.updateProfile(8, { user_id: 9 }), (error) => error.status === 400);
    await assert.rejects(userProfileService.updateProfile(8, { institution_name: "x".repeat(151) }), (error) => error.status === 400);
    await assert.rejects(userProfileService.updateProfile(8, { institution_name: 42 }), (error) => error.status === 400);
    await assert.rejects(userProfileService.updateProfile(8, { tax_document: "111.111.111-11" }), (error) => error.status === 400);
  });
});

test("model persiste e recupera instituição usando exclusivamente o user_id autenticado", async () => {
  const { userProfileModel } = await import("../../src/models/userProfileModel.js");
  const statements = [];
  const client = {
    async query(sql, values) {
      statements.push({ sql, values });
      return { rows: [{ user_id: values[0], institution_name: "Escola Central" }] };
    },
  };

  const saved = await userProfileModel.updateFields(27, { institution_name: "Escola Central" }, client);
  assert.equal(saved.user_id, 27);
  assert.equal(saved.institution_name, "Escola Central");
  assert.match(statements[0].sql, /institution_name/);
  assert.equal(statements[0].values[0], 27);
  assert.equal(statements[0].values[5], "Escola Central");
  assert.deepEqual(statements[0].values.slice(6), [false, false, false, false, true]);

  const profile = await userProfileModel.findByUserId(27, client);
  assert.equal(profile.user_id, 27);
  assert.match(statements[1].sql, /WHERE user_id = \$1/);
  assert.deepEqual(statements[1].values, [27]);
});

test("upload confirma conteúdo, normaliza para WebP e salva somente para o usuário autenticado", async () => {
  const input = await sharp({ create: { width: 120, height: 80, channels: 3, background: "#8855cc" } }).jpeg().toBuffer();
  let saved;
  await withProfileDoubles({
    saveAvatar: async (userId, buffer, mimeType) => {
      saved = { userId, buffer, mimeType };
      return { has_avatar: true, avatar_updated_at: new Date("2026-01-01T00:00:00Z") };
    },
  }, async () => {
    const result = await userProfileService.saveAvatar(13, input, "image/jpeg");
    assert.equal(saved.userId, 13);
    assert.equal(saved.mimeType, "image/webp");
    assert.equal((await sharp(saved.buffer).metadata()).format, "webp");
    assert.equal(result.has_avatar, true);
  });
});

test("upload rejeita MIME falso, SVG, conteúdo inválido e arquivo acima de 2 MB", async () => {
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } }).png().toBuffer();
  await assert.rejects(userProfileService.saveAvatar(1, png, "image/jpeg"), (error) => error.status === 415);
  await assert.rejects(userProfileService.saveAvatar(1, Buffer.from("<svg></svg>"), "image/svg+xml"), (error) => error.status === 415);
  await assert.rejects(userProfileService.saveAvatar(1, Buffer.from("not an image"), "image/png"), (error) => error.status === 422);
  await assert.rejects(userProfileService.saveAvatar(1, Buffer.alloc(2 * 1024 * 1024 + 1), "image/jpeg"), (error) => error.status === 413);
});

test("foto só pode ser buscada pelo usuário autenticado e remoção é idempotente", async () => {
  const requested = [];
  let deleteCount = 0;
  await withProfileDoubles({
    findAvatarByUserId: async (userId) => {
      requested.push(userId);
      return { avatar_data: Buffer.from("webp"), avatar_mime_type: "image/webp" };
    },
    deleteAvatar: async (userId) => {
      requested.push(userId);
      deleteCount += 1;
      return true;
    },
  }, async () => {
    const avatar = await userProfileService.getAvatar(31);
    assert.equal(avatar.buffer.toString(), "webp");
    await userProfileService.deleteAvatar(31);
    await userProfileService.deleteAvatar(31);
  });
  assert.deepEqual(requested, [31, 31, 31]);
  assert.equal(deleteCount, 2);
});

test("conta Demo é bloqueada no middleware antes de qualquer escrita de perfil", () => {
  let status;
  let continued = false;
  readOnlyDemoMiddleware({ user: { isDemo: true } }, {
    status(value) { status = value; return this; },
    json() { return this; },
  }, () => { continued = true; });
  assert.equal(status, 403);
  assert.equal(continued, false);
});
