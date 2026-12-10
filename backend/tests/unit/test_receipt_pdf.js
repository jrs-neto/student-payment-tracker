import assert from "node:assert/strict";
import test from "node:test";

import { receiptPdfService } from "../../src/services/receiptPdfService.js";

const sampleReceipt = {
  receipt_number: "12",
  amount_received: "1234.56",
  payer_name: "João da Silva",
  payer_document: "529.982.247-25",
  preposition: "à",
  description: "mensalidade de março",
  issuer_name: "José Exemplo",
  issuer_institution_name: "Escola Horizonte",
  issuer_document: "12.ABC.345/01DE-35",
  issuer_phone: "+55 11 99999-0000",
  city: "São Paulo",
  payment_date: "2026-03-10",
  payment_method: "Pix",
  two_copies: false,
};

function pdfContent(pdf) {
  const source = pdf.toString("latin1");
  const textOperators = [...source.matchAll(/\[([^\]]+)\]\s*TJ/g)];
  const textBytes = textOperators.flatMap((operator) =>
    [...operator[1].matchAll(/<([0-9a-f]+)>/gi)].map((match) => Buffer.from(match[1], "hex")),
  );
  return Buffer.concat(textBytes);
}

function unicodeCmaps(pdf) {
  const source = pdf.toString("latin1");
  return [...source.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .map((match) => match[1])
    .filter((stream) => stream.includes("begincmap"));
}

function unicodeHex(value) {
  return [...value].map((character) => {
    const codePoint = character.codePointAt(0);
    if (codePoint <= 0xffff) return codePoint.toString(16).padStart(4, "0");
    const scalar = codePoint - 0x10000;
    const highSurrogate = 0xd800 + (scalar >> 10);
    const lowSurrogate = 0xdc00 + (scalar & 0x3ff);
    return `${highSurrogate.toString(16)}${lowSurrogate.toString(16)}`;
  }).join("").toUpperCase();
}

function hasPdfText(pdf, value) {
  if (hasRepeatedPdfText(pdf, value, 1)) return true;
  const destinations = unicodeCmaps(pdf).join("").replace(/\s/g, "").toUpperCase();
  return [...value].every((character) => destinations.includes(`<${unicodeHex(character)}>`));
}

function hasRepeatedPdfText(pdf, value, minimumOccurrences) {
  const encodedContent = pdfContent(pdf).toString("hex").toUpperCase();
  for (const cmap of unicodeCmaps(pdf)) {
    const cidByUnicode = new Map();
    for (const match of cmap.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*\[([^\]]+)\]/gi)) {
      const firstCid = Number.parseInt(match[1], 16);
      const destinations = [...match[3].matchAll(/<([0-9a-f\s]+)>/gi)];
      destinations.forEach((destination, index) => {
        cidByUnicode.set(destination[1].replace(/\s/g, "").toUpperCase(), (firstCid + index).toString(16).padStart(4, "0").toUpperCase());
      });
    }

    const sequence = [...value].map((character) => cidByUnicode.get(unicodeHex(character))).join("");
    if (!sequence) continue;
    const occurrences = encodedContent.split(sequence).length - 1;
    if (occurrences >= minimumOccurrences) return true;
  }

  return false;
}

function pageCount(pdf) {
  return Number(pdf.toString("latin1").match(/\/Count\s+(\d+)/)?.[1] || 0);
}

test("gera PDF válido de uma via com snapshot formatado e nome seguro", async () => {
  const { buffer, filename } = await receiptPdfService.generateReceiptPdf(sampleReceipt);

  assert.equal(buffer.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.equal(filename, "recibo-000012.pdf");
  assert.equal(pageCount(buffer), 1);
  assert.ok(hasRepeatedPdfText(buffer, "Recibo de Pagamento", 1));
  assert.ok(!hasRepeatedPdfText(buffer, "000012", 1));
  assert.ok(hasPdfText(buffer, "João da Silva"));
  assert.ok(hasPdfText(buffer, "529.982.247-25"));
  assert.ok(hasPdfText(buffer, "R$"));
  assert.ok(hasPdfText(buffer, "1.234,56"));
  assert.ok(hasPdfText(buffer, "Referente à mensalidade de março"));
  assert.ok(hasPdfText(buffer, "José Exemplo"));
  assert.ok(hasPdfText(buffer, "Escola ou instituição"));
  assert.ok(hasPdfText(buffer, "Escola Horizonte"));
  assert.ok(hasPdfText(buffer, "mil duzentos e trinta e quatro reais e cinquenta e seis centavos"));
  assert.ok(hasPdfText(buffer, "Assinatura do emissor"));
  assert.ok(hasPdfText(buffer, "12.ABC.345/01DE-35"));
  assert.ok(hasPdfText(buffer, "+55 11 99999-0000"));
  assert.ok(hasPdfText(buffer, "São Paulo"));
  assert.ok(hasPdfText(buffer, "10/03/2026"));
  assert.ok(hasPdfText(buffer, "Pix"));
});

test("incorpora mapeamento Unicode para ideogramas e emojis no PDF", async () => {
  const receipt = { ...sampleReceipt, payer_name: "中小明 😀 🚀" };
  const { buffer } = await receiptPdfService.generateReceiptPdf(receipt);
  const pdf = buffer.toString("latin1");

  assert.match(pdf, /\/ToUnicode\s+\d+\s+0\s+R/);
  assert.ok(pdf.includes("NotoSansCJKjp-Regular"));
  assert.ok(pdf.includes("NotoEmoji-Regular"));
  assert.match(pdf, /\/FontFile(?:2|3)\s+\d+\s+0\s+R/);
  assert.ok(hasPdfText(buffer, "中小明 😀 🚀"));
});

test("omite documentos e telefone quando não estão no snapshot", async () => {
  const receipt = {
    ...sampleReceipt,
    payer_document: null,
    issuer_document: null,
    issuer_phone: null,
  };
  const { buffer } = await receiptPdfService.generateReceiptPdf(receipt);

  assert.ok(!hasRepeatedPdfText(buffer, "CPF/CNPJ do pagador", 1));
  assert.ok(!hasRepeatedPdfText(buffer, "CPF/CNPJ do emissor", 1));
  assert.ok(!hasRepeatedPdfText(buffer, "Telefone", 1));
});

test("omite nome de instituição vazio e o espaço correspondente no PDF", async () => {
  const { buffer } = await receiptPdfService.generateReceiptPdf({
    ...sampleReceipt,
    issuer_institution_name: "   ",
  });
  assert.ok(!hasRepeatedPdfText(buffer, "Escola ou instituição", 1));
  assert.ok(!hasRepeatedPdfText(buffer, "Escola Horizonte", 1));
});

test("gera duas vias idênticas em páginas A4 separadas", async () => {
  const { buffer } = await receiptPdfService.generateReceiptPdf({ ...sampleReceipt, two_copies: true });

  assert.equal(pageCount(buffer), 2);
  assert.equal([...buffer.toString("latin1").matchAll(/\/MediaBox\s*\[0 0 595\.28 841\.89\]/g)].length, 2);
  assert.ok(hasRepeatedPdfText(buffer, "Recibo de Pagamento", 2));
  assert.ok(hasRepeatedPdfText(buffer, "João da Silva", 2));
  assert.ok(!hasRepeatedPdfText(buffer, "000012", 1));
});
