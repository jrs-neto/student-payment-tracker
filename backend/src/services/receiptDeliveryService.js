import { gmailService } from "./gmailService.js";
import { receiptPdfService } from "./receiptPdfService.js";
import { receiptService } from "./receiptService.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function createSafeError(message, status) {
  const error = new Error(message);
  error.status = status;
  error.isSafe = true;
  return error;
}

async function generatePersistedReceiptPdf(receiptId, userId) {
  const receipt = await receiptService.getReceipt(receiptId, userId);
  const pdf = await receiptPdfService.generateReceiptPdf(receipt);
  return { ...pdf, receipt };
}

export const receiptDeliveryService = {
  async getReceiptPdf(receiptId, userId) {
    const { buffer, filename } = await generatePersistedReceiptPdf(receiptId, userId);
    return { buffer, filename };
  },

  async emailReceipt(receiptId, userId, requestId) {
    const receipt = await receiptService.getReceipt(receiptId, userId);
    const recipient = typeof receipt.recipient_email === "string" ? receipt.recipient_email.trim() : "";
    if (!EMAIL_PATTERN.test(recipient)) {
      throw createSafeError("Este recibo não possui um e-mail de destinatário válido.", 422);
    }
    const { buffer, filename } = await receiptPdfService.generateReceiptPdf(receipt);

    const result = await gmailService.sendGmailMessageWithAttachment({
      recipient,
      subject: `Recibo nº ${receipt.receipt_number}`,
      text: `Olá!\n\nSegue em anexo o recibo nº ${receipt.receipt_number}.`,
      attachment: buffer,
      filename,
      requestId,
      userId,
    });

    return {
      message: "Recibo enviado por e-mail.",
      ...(result?.messageId ? { messageId: result.messageId } : {}),
    };
  },
};
