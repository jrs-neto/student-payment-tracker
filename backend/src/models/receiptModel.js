import pool from "../config/database.js";

export const receiptModel = {
  async lockPaidMonthlyRecord(client, monthlyRecordId, userId) {
    const result = await client.query(
      `
      SELECT id, is_paid
      FROM public.monthly_records
      WHERE id = $1
        AND user_id = $2
      FOR UPDATE;
    `,
      [monthlyRecordId, userId],
    );

    return result.rows[0] || null;
  },

  async findByMonthlyRecord(client, monthlyRecordId, userId) {
    const result = await client.query(
      `
      SELECT id
      FROM public.receipts
      WHERE monthly_record_id = $1
        AND user_id = $2
      LIMIT 1;
    `,
      [monthlyRecordId, userId],
    );

    return result.rows[0] || null;
  },

  async nextReceiptNumber(client, userId) {
    const result = await client.query(
      `
      INSERT INTO public.receipt_number_counters (user_id, last_number)
      VALUES ($1, 1)
      ON CONFLICT (user_id)
      DO UPDATE SET last_number = public.receipt_number_counters.last_number + 1
      RETURNING last_number;
    `,
      [userId],
    );

    return result.rows[0].last_number;
  },

  async create(client, receipt, userId, receiptNumber) {
    const result = await client.query(
      `
      INSERT INTO public.receipts (
        user_id,
        receipt_number,
        monthly_record_id,
        amount_received,
        payer_name,
        payer_document,
        payer_type,
        preposition,
        description,
        issuer_name,
        issuer_institution_name,
        issuer_document,
        issuer_phone,
        city,
        payment_date,
        payment_method,
        two_copies,
        recipient_email
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9,
        $10, $11, $12, $13, $14, $15, $16, $17, $18
      )
      RETURNING *;
    `,
      [
        userId,
        receiptNumber,
        receipt.monthly_record_id,
        receipt.amount_received,
        receipt.payer_name,
        receipt.payer_document,
        receipt.payer_type,
        receipt.preposition,
        receipt.description,
        receipt.issuer_name,
        receipt.issuer_institution_name,
        receipt.issuer_document,
        receipt.issuer_phone,
        receipt.city,
        receipt.payment_date,
        receipt.payment_method,
        receipt.two_copies,
        receipt.recipient_email,
      ],
    );

    return result.rows[0];
  },

  async listByUser(userId) {
    const result = await pool.query(
      `
      SELECT *
      FROM public.receipts
      WHERE user_id = $1
      ORDER BY issued_at DESC, id DESC;
    `,
      [userId],
    );

    return result.rows;
  },

  async findById(receiptId, userId) {
    const result = await pool.query(
      `
      SELECT *
      FROM public.receipts
      WHERE id = $1
        AND user_id = $2;
    `,
      [receiptId, userId],
    );

    return result.rows[0] || null;
  },

  async updateRecipientEmail(receiptId, userId, recipientEmail) {
    const result = await pool.query(
      `
      UPDATE public.receipts
      SET recipient_email = $1
      WHERE id = $2 AND user_id = $3
      RETURNING *;
    `,
      [recipientEmail, receiptId, userId],
    );

    return result.rows[0] || null;
  },
};
