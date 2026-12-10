import { validateBrazilianDocument } from "./receiptValidation.js";

export function getProfileValidationError(profile) {
  if (typeof profile.professional_name !== "string" || profile.professional_name.trim().length > 150) {
    return "O nome completo deve ter no máximo 150 caracteres.";
  }

  if (typeof profile.phone !== "string" || profile.phone.trim().length > 32) {
    return "O telefone deve ter no máximo 32 caracteres.";
  }

  if (typeof profile.city !== "string" || profile.city.trim().length > 150) {
    return "A cidade deve ter no máximo 150 caracteres.";
  }

  const institutionName = profile.institution_name ?? "";
  if (typeof institutionName !== "string" || institutionName.trim().length > 150) {
    return "O nome da escola ou instituição deve ter no máximo 150 caracteres.";
  }

  const taxDocument = profile.tax_document;

  // O documento fiscal é opcional.
  // Se informado, precisa ser um CPF ou CNPJ válido.
  if (taxDocument !== null && taxDocument !== undefined) {
    if (typeof taxDocument !== "string") {
      return "Informe um CPF ou CNPJ válido.";
    }

    if (taxDocument.trim() && !validateBrazilianDocument(taxDocument)) {
      return "Informe um CPF ou CNPJ válido.";
    }
  }

  return null;
}
