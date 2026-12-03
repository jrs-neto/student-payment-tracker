import "dotenv/config";
import pool from "../src/config/database.js";
import { monthlyReminderService } from "../src/services/monthlyReminderService.js";
import { sendGmailMessage } from "../src/services/gmailService.js";

async function main() {
  const mode = process.env.REMINDER_MODE || "preview";

  try {
    if (!["preview", "send"].includes(mode)) {
      throw new Error("REMINDER_MODE deve ser 'preview' ou 'send'.");
    }

    if (mode === "send" && process.env.ENABLE_EMAIL_SENDING !== "true") {
      throw new Error("Envio bloqueado. Defina ENABLE_EMAIL_SENDING=true para confirmar.");
    }

    if (mode === "preview") {
      const preview = await monthlyReminderService.preview();

      console.log("Prévia dos lembretes concluída.");
      console.log(`Data de referência (America/Sao_Paulo): ${preview.today}`);
      console.log(`Mensalidades elegíveis: ${preview.eligibleRecords}`);
      console.log(`Grupos de destinatários: ${preview.recipientGroups}`);
      console.log("Nenhum e-mail foi enviado e nenhum registro de histórico foi alterado.");
      return;
    }

    const result = await monthlyReminderService.send({
      sendEmail: sendGmailMessage,
    });

    console.log("Processamento de lembretes concluído.");
    console.log(`Data de referência (America/Sao_Paulo): ${result.today}`);
    console.log(`Mensalidades processadas: ${result.claimedRecords}`);
    console.log(`Grupos de destinatários: ${result.recipientGroups}`);
    console.log(`Grupos enviados: ${result.sentGroups}`);
    console.log(`Grupos com falha: ${result.failedGroups}`);

    if (result.failedGroups > 0) {
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Falha no processamento de lembretes:", error.message);
  process.exitCode = 1;
});
