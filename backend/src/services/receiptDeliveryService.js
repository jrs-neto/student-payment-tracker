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

  async emailReceipt(receiptId, userId, recipientEmail, requestId) {
    const receipt = await receiptService.getReceipt(receiptId, userId);
    const recipient = typeof recipientEmail === "string" ? recipientEmail.trim() : "";

    if (recipient.length > 320 || !EMAIL_PATTERN.test(recipient)) {
      throw createSafeError("E-mail do destinatário inválido.", 400);
    }

    const { buffer, filename } = await receiptPdfService.generateReceiptPdf(receipt);

    // Se o Gmail falhar, a operação é interrompida e o endereço não é alterado.
    const result = await gmailService.sendGmailMessageWithAttachment({
      recipient,
      subject: `Recibo nº ${receipt.receipt_number}`,
      text: `Olá!\n\nSegue em anexo o recibo nº ${receipt.receipt_number}.`,
      attachment: buffer,
      filename,
      requestId,
      userId,
    });

    // O envio já foi aceito pelo Gmail. Uma falha daqui em diante
    // não deve ser apresentada como se o e-mail não tivesse sido enviado.
    try {
      await receiptService.updateRecipientEmail(receiptId, userId, recipient);

      return {
        message: "Recibo enviado por e-mail.",
        recipientEmailSaved: true,
        ...(result?.messageId ? { messageId: result.messageId } : {}),
      };
    } catch {
      return {
        message:
          "O e-mail foi enviado, mas não foi possível salvar o novo endereço no histórico. O endereço anterior foi mantido. Não reenvie o recibo; verifique o envio antes de tentar novamente.",
        recipientEmailSaved: false,
        ...(result?.messageId ? { messageId: result.messageId } : {}),
      };
    }
  },
};
