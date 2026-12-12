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
  let stage = "receipt_lookup";
  try {
    const receipt = await receiptService.getReceipt(receiptId, userId);
    stage = "receipt_pdf_generation";
    const pdf = await receiptPdfService.generateReceiptPdf(receipt);
    return { ...pdf, receipt };
  } catch (error) {
    if (error && typeof error === "object" && !error.stage) error.stage = stage;
    throw error;
  }
}

export const receiptDeliveryService = {
  async getReceiptPdf(receiptId, userId) {
    const { buffer, filename } = await generatePersistedReceiptPdf(receiptId, userId);
    return { buffer, filename };
  },

  async emailReceipt(receiptId, userId, recipientEmail, requestId) {
    let stage = "receipt_lookup";
    let receipt;
    try {
      receipt = await receiptService.getReceipt(receiptId, userId);
    } catch (error) {
      if (error && typeof error === "object" && !error.stage) error.stage = stage;
      throw error;
    }
    const recipient = typeof recipientEmail === "string" ? recipientEmail.trim() : "";

    if (recipient.length > 320 || !EMAIL_PATTERN.test(recipient)) {
      throw createSafeError("E-mail do destinatário inválido.", 400);
    }

    let buffer;
    let filename;
    stage = "receipt_pdf_generation";
    try {
      ({ buffer, filename } = await receiptPdfService.generateReceiptPdf(receipt));
    } catch (error) {
      if (error && typeof error === "object" && !error.stage) error.stage = stage;
      throw error;
    }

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
    } catch (error) {
      console.error("Falha ao salvar destinatário após envio confirmado:", {
        requestId,
        stage: "recipient_email_persistence_after_send",
        errorType:
          typeof error?.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(error.name) ? error.name : "Error",
        httpStatus:
          Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : undefined,
      });
      return {
        message:
          "O e-mail foi enviado, mas não foi possível salvar o novo endereço no histórico. O endereço anterior foi mantido. Não reenvie o recibo; verifique o envio antes de tentar novamente.",
        recipientEmailSaved: false,
        ...(result?.messageId ? { messageId: result.messageId } : {}),
      };
    }
  },
};
