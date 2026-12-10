import sharp from "sharp";
import { userProfileModel } from "../models/userProfileModel.js";
import { validateBrazilianDocument } from "./receiptService.js";

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const MAX_INPUT_PIXELS = 25_000_000;
const MAX_INPUT_DIMENSION = 8000;
const OUTPUT_MIME_TYPE = "image/webp";
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const PROFILE_FIELDS = new Set(["professional_name", "tax_document", "phone", "city", "institution_name"]);

function createSafeError(message, status) {
  const error = new Error(message);
  error.status = status;
  error.isSafe = true;
  return error;
}

function validateUserId(userId) {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw createSafeError("Usuário autenticado inválido.", 401);
  }
}

function optionalText(value, label, maxLength) {
  if (value === null) return null;
  if (typeof value !== "string" || value.trim().length > maxLength) {
    throw createSafeError(`${label} inválido.`, 400);
  }
  return value.trim() || null;
}

function serializeProfile(profile) {
  return {
    professional_name: profile?.professional_name ?? null,
    tax_document: profile?.tax_document ?? null,
    phone: profile?.phone ?? null,
    city: profile?.city ?? null,
    institution_name: profile?.institution_name ?? null,
    has_avatar: profile?.has_avatar === true,
    avatar_url: profile?.has_avatar === true ? "/api/profile/avatar" : null,
    avatar_updated_at: profile?.avatar_updated_at ?? null,
  };
}

async function normalizeAvatar(buffer, contentType) {
  if (!ALLOWED_MIME_TYPES.has(contentType)) {
    throw createSafeError("Formato de imagem não permitido. Use JPEG, PNG ou WebP.", 415);
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw createSafeError("Envie um arquivo de imagem válido.", 400);
  }
  if (buffer.length > MAX_AVATAR_BYTES) {
    throw createSafeError("A foto deve ter no máximo 2 MB.", 413);
  }

  try {
    const image = sharp(buffer, { failOn: "error", limitInputPixels: MAX_INPUT_PIXELS, animated: false });
    const metadata = await image.metadata();
    const expectedFormat = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp" }[contentType];
    if (metadata.format !== expectedFormat) {
      throw createSafeError("O conteúdo do arquivo não corresponde ao formato informado.", 415);
    }
    if (!metadata.width || !metadata.height || metadata.width > MAX_INPUT_DIMENSION || metadata.height > MAX_INPUT_DIMENSION) {
      throw createSafeError("As dimensões da imagem excedem o limite permitido.", 413);
    }

    const normalized = await image
      .rotate()
      .resize(512, 512, { fit: "cover", withoutEnlargement: true })
      .webp({ quality: 82, effort: 4 })
      .toBuffer();

    if (normalized.length > MAX_AVATAR_BYTES) {
      throw createSafeError("A imagem processada excede o limite permitido.", 413);
    }
    return normalized;
  } catch (error) {
    if (error?.isSafe === true) throw error;
    throw createSafeError("O arquivo enviado não contém uma imagem válida.", 422);
  }
}

export const userProfileService = {
  async getProfile(userId) {
    validateUserId(userId);
    return serializeProfile(await userProfileModel.findByUserId(userId));
  },

  async updateProfile(userId, body) {
    validateUserId(userId);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw createSafeError("Dados de perfil inválidos.", 400);
    }
    if (Object.keys(body).some((key) => !PROFILE_FIELDS.has(key))) {
      throw createSafeError("Foram enviados campos não permitidos.", 400);
    }

    const patch = {};
    if (Object.hasOwn(body, "professional_name")) {
      patch.professional_name = optionalText(body.professional_name, "Nome profissional", 150);
    }
    if (Object.hasOwn(body, "tax_document")) {
      patch.tax_document = validateBrazilianDocument(body.tax_document, "CPF/CNPJ");
    }
    if (Object.hasOwn(body, "phone")) patch.phone = optionalText(body.phone, "Telefone", 32);
    if (Object.hasOwn(body, "city")) patch.city = optionalText(body.city, "Cidade", 150);
    if (Object.hasOwn(body, "institution_name")) {
      patch.institution_name = optionalText(body.institution_name, "Nome da escola ou instituição", 150);
    }

    return serializeProfile(await userProfileModel.updateFields(userId, patch));
  },

  async saveAvatar(userId, buffer, contentType) {
    validateUserId(userId);
    const normalized = await normalizeAvatar(buffer, contentType);
    return serializeProfile(await userProfileModel.saveAvatar(userId, normalized, OUTPUT_MIME_TYPE));
  },

  async getAvatar(userId) {
    validateUserId(userId);
    const avatar = await userProfileModel.findAvatarByUserId(userId);
    if (!avatar) throw createSafeError("Foto de perfil não encontrada.", 404);
    return { buffer: avatar.avatar_data, mimeType: avatar.avatar_mime_type };
  },

  async deleteAvatar(userId) {
    validateUserId(userId);
    await userProfileModel.deleteAvatar(userId);
  },
};

export const userProfileLimits = { maxAvatarBytes: MAX_AVATAR_BYTES };
