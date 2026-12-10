import PDFDocument from "pdfkit";
import { fileURLToPath } from "node:url";
import { amountInWords } from "./currencyInWords.js";

const PAGE_MARGIN = 52;
const FONT_FILES = {
  regular: fileURLToPath(new URL("../../assets/fonts/NotoSansCJKjp-Regular.otf", import.meta.url)),
  bold: fileURLToPath(new URL("../../assets/fonts/NotoSansCJKjp-Bold.otf", import.meta.url)),
  emoji: fileURLToPath(new URL("../../assets/fonts/NotoEmoji.ttf", import.meta.url)),
};
const CJK_PATTERN = /[\u2E80-\uA4CF\uAC00-\uD7AF\uF900-\uFAFF\u{20000}-\u{3134F}]/u;
const EMOJI_PATTERN = /\p{Extended_Pictographic}|\p{Emoji_Presentation}/u;
const GRAPHEME_SEGMENTER = new Intl.Segmenter("pt-BR", { granularity: "grapheme" });

function registerReceiptFonts(doc) {
  doc.registerFont("Receipt-Regular", FONT_FILES.regular);
  doc.registerFont("Receipt-Bold", FONT_FILES.bold);
  doc.registerFont("Receipt-Emoji", FONT_FILES.emoji);
}

function getFontRuns(value, weight = "regular") {
  const text = String(value);
  const runs = [];

  for (const { segment } of GRAPHEME_SEGMENTER.segment(text)) {
    const font = EMOJI_PATTERN.test(segment)
      ? "Receipt-Emoji"
      : CJK_PATTERN.test(segment)
        ? "Receipt-Regular"
        : weight === "bold"
          ? "Receipt-Bold"
          : "Receipt-Regular";
    const previousRun = runs.at(-1);

    if (previousRun?.font === font) previousRun.text += segment;
    else runs.push({ text: segment, font });
  }

  return runs;
}

function writeText(doc, value, options, weight = "regular") {
  const runs = getFontRuns(value, weight);
  runs.forEach((run, index) => {
    doc.font(run.font).text(run.text, {
      ...options,
      continued: index < runs.length - 1,
    });
  });
}

function formatCurrency(value) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(Number(value));
}

function formatDate(value) {
  const dateValue = value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? "").slice(0, 10);
  const match = dateValue.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : dateValue;
}

function getReceiptNumber(receipt) {
  const receiptNumber = String(receipt.receipt_number ?? "");
  if (!/^\d+$/.test(receiptNumber)) throw new TypeError("Número de recibo inválido.");
  return receiptNumber.padStart(6, "0");
}

function addField(doc, label, value) {
  if (value === undefined || value === null || String(value).trim() === "") return;

  const width = doc.page.width - PAGE_MARGIN * 2;
  const text = String(value);
  const labelText = `${label}:`;
  const valueHeight = doc.heightOfString(text, { width, font: "Receipt-Regular", fontSize: 12, lineGap: 3 });
  const labelHeight = doc.heightOfString(labelText, { width, font: "Receipt-Bold", fontSize: 9 });
  const minimumFirstLineHeight = Math.min(valueHeight, 18);
  const remainingHeight = doc.page.height - doc.page.margins.bottom - doc.y;

  if (remainingHeight < labelHeight + minimumFirstLineHeight + 12) doc.addPage();

  doc
    .fontSize(9)
    .fillColor("#5b6472");
  writeText(doc, labelText, { width }, "bold");
  doc
    .fontSize(12)
    .fillColor("#172033");
  writeText(doc, text, { width, lineGap: 3 });
  doc.moveDown(0.65);
}

function renderCopy(doc, receipt, copyLabel) {
  const contentWidth = doc.page.width - PAGE_MARGIN * 2;

  doc
    .fontSize(23)
    .fillColor("#172033");
  writeText(doc, "Recibo de Pagamento", { align: "center", width: contentWidth }, "bold");
  if (copyLabel) {
    doc.moveDown(0.3).fontSize(9).fillColor("#5b6472");
    writeText(doc, copyLabel, { align: "center", width: contentWidth });
  }
  doc.moveDown(0.8).fontSize(10).fillColor("#5b6472");
  writeText(doc, "RECIBO", { align: "center", width: contentWidth }, "bold");
  doc.moveDown(0.8);
  doc
    .strokeColor("#d6dbe3")
    .lineWidth(1)
    .moveTo(PAGE_MARGIN, doc.y)
    .lineTo(doc.page.width - PAGE_MARGIN, doc.y)
    .stroke();
  doc.moveDown(1);

  addField(doc, "Valor recebido", formatCurrency(receipt.amount_received));
  addField(doc, "Valor por extenso", amountInWords(receipt.amount_received));
  addField(doc, "Pagador", receipt.payer_name);
  if (receipt.payer_document) addField(doc, "CPF/CNPJ do pagador", receipt.payer_document);

  const preposition = String(receipt.preposition ?? "").trim();
  const description = String(receipt.description ?? "").trim();
  addField(doc, "Referente", `${preposition}${preposition ? " " : ""}${description}`);
  addField(doc, "Forma de pagamento", receipt.payment_method);

  addField(doc, "Beneficiário / emissor", receipt.issuer_name);
  if (typeof receipt.issuer_institution_name === "string" && receipt.issuer_institution_name.trim()) {
    addField(doc, "Escola ou instituição", receipt.issuer_institution_name.trim());
  }
  if (receipt.issuer_document) addField(doc, "CPF/CNPJ do emissor", receipt.issuer_document);
  if (receipt.issuer_phone) addField(doc, "Telefone", receipt.issuer_phone);

  addField(doc, "Local e data do pagamento", `${receipt.city}, ${formatDate(receipt.payment_date)}`);

  doc.moveDown(2.5);
  const signatureWidth = Math.min(270, contentWidth);
  const signatureLeft = PAGE_MARGIN + (contentWidth - signatureWidth) / 2;
  doc.strokeColor("#667085").lineWidth(0.8)
    .moveTo(signatureLeft, doc.y)
    .lineTo(signatureLeft + signatureWidth, doc.y)
    .stroke();
  doc.moveDown(0.35).fontSize(9).fillColor("#5b6472");
  writeText(doc, "Assinatura do emissor", { align: "center", width: contentWidth });
}

function generateReceiptPdf(receipt) {
  if (!receipt || typeof receipt !== "object") throw new TypeError("Dados do recibo inválidos.");
  const receiptNumber = getReceiptNumber(receipt);
  const filename = `recibo-${receiptNumber}.pdf`;

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: PAGE_MARGIN, right: PAGE_MARGIN, bottom: PAGE_MARGIN, left: PAGE_MARGIN },
      compress: false,
      info: { Title: "Recibo de Pagamento", Author: "Student Payment Tracker" },
    });
    registerReceiptFonts(doc);
    const chunks = [];

    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve({ buffer: Buffer.concat(chunks), filename }));

    try {
      const copies = receipt.two_copies === true ? 2 : 1;
      for (let copyIndex = 0; copyIndex < copies; copyIndex += 1) {
        if (copyIndex > 0) doc.addPage();
        const copyLabel = copies === 2 ? `${copyIndex + 1}ª VIA` : "";
        renderCopy(doc, receipt, copyLabel);
      }
      doc.end();
    } catch (error) {
      doc.destroy(error);
    }
  });
}

export const receiptPdfService = { generateReceiptPdf };
