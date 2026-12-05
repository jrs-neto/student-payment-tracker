const UNITS = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove"];
const TEENS = ["dez", "onze", "doze", "treze", "quatorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"];
const TENS = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
const HUNDREDS = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"];

function underThousand(value) {
  if (value === 0) return "";
  if (value === 100) return "cem";
  const parts = [];
  const hundred = Math.floor(value / 100);
  const remainder = value % 100;
  if (hundred) parts.push(HUNDREDS[hundred]);
  if (remainder >= 10 && remainder < 20) parts.push(TEENS[remainder - 10]);
  else {
    const ten = Math.floor(remainder / 10);
    const unit = remainder % 10;
    if (ten) parts.push(TENS[ten]);
    if (unit) parts.push(UNITS[unit]);
  }
  return parts.join(" e ");
}

function integerInWords(value) {
  if (value === 0) return "zero";
  const scales = [
    { divisor: 1_000_000_000, singular: "bilhão", plural: "bilhões" },
    { divisor: 1_000_000, singular: "milhão", plural: "milhões" },
    { divisor: 1_000, singular: "mil", plural: "mil" },
    { divisor: 1, singular: "", plural: "" },
  ];
  const parts = [];
  const groupValues = [];
  let remainder = value;
  for (const scale of scales) {
    const group = Math.floor(remainder / scale.divisor);
    remainder %= scale.divisor;
    if (!group) continue;
    groupValues.push(group);
    const words = scale.divisor === 1_000 && group === 1 ? "" : underThousand(group);
    const label = scale.divisor === 1 ? "" : ` ${group === 1 ? scale.singular : scale.plural}`;
    parts.push(`${words}${label}`.trim());
  }
  const separator = groupValues.length > 1 && groupValues.at(-1) < 100 ? " e " : " ";
  return parts.join(separator);
}

export function amountInWords(value) {
  const match = String(value).match(/^(\d{1,10})(?:\.(\d{1,2}))?$/);
  if (!match) throw new RangeError("Valor monetário fora do intervalo suportado.");
  const reais = Number(match[1]);
  const centavos = Number((match[2] ?? "").padEnd(2, "0"));
  if (reais > 9_999_999_999) throw new RangeError("Valor monetário fora do intervalo suportado.");
  const parts = [];
  if (reais) parts.push(`${integerInWords(reais)} ${reais === 1 ? "real" : "reais"}`);
  if (centavos) parts.push(`${integerInWords(centavos)} ${centavos === 1 ? "centavo" : "centavos"}`);
  return parts.length ? parts.join(" e ") : "zero reais";
}
