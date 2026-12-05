const FORMATTING_CHARACTERS = /[.\-/\s]/g;

function isRepeatedDigits(value) {
  return /^([0-9])\1+$/.test(value);
}

function isValidCpf(cpf) {
  if (cpf.length !== 11 || isRepeatedDigits(cpf)) return false;
  const calculateDigit = (length) => {
    let sum = 0;
    for (let index = 0; index < length; index += 1) {
      sum += Number(cpf[index]) * (length + 1 - index);
    }
    const remainder = (sum * 10) % 11;
    return remainder === 10 ? 0 : remainder;
  };
  return calculateDigit(9) === Number(cpf[9]) && calculateDigit(10) === Number(cpf[10]);
}

function isValidNumericCnpj(cnpj) {
  if (cnpj.length !== 14 || isRepeatedDigits(cnpj)) return false;
  const calculateDigit = (length) => {
    const weights = length === 12
      ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
      : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((total, weight, index) => total + Number(cnpj[index]) * weight, 0);
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  return calculateDigit(12) === Number(cnpj[12]) && calculateDigit(13) === Number(cnpj[13]);
}

function isValidAlphanumericCnpj(cnpj) {
  const calculateDigit = (length) => {
    let sum = 0;
    for (let index = 0; index < length; index += 1) {
      const value = cnpj.charCodeAt(index) - 48;
      const weight = 2 + ((length - 1 - index) % 8);
      sum += value * weight;
    }
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  return calculateDigit(12) === Number(cnpj[12]) && calculateDigit(13) === Number(cnpj[13]);
}

export function normalizeBrazilianDocument(value) {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return null;
  return typeof value === "string" ? value.trim().toUpperCase() : value;
}

export function validateBrazilianDocument(value) {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return true;
  if (typeof value !== "string") return false;
  const original = value.trim();
  if (original.length > 18 || !/^[A-Za-z0-9.\-/\s]+$/.test(original)) return false;

  const document = original.toUpperCase();
  const compact = document.replace(FORMATTING_CHARACTERS, "");
  if (/^\d{11}$/.test(compact)) return isValidCpf(compact);
  if (/^\d{14}$/.test(compact)) {
    return isValidNumericCnpj(compact) || isValidAlphanumericCnpj(compact);
  }
  if (/^[A-Z0-9]{12}\d{2}$/.test(compact)) return isValidAlphanumericCnpj(compact);
  return false;
}
