import { receiptService } from "../services/receiptService.js";
import { receiptDeliveryService } from "../services/receiptDeliveryService.js";

export const receiptController = {
  async create(req, res, next) {
    try {
      const receipt = await receiptService.createReceipt(req.body, req.user.id);
      return res.status(201).json(receipt);
    } catch (error) {
      next(error);
    }
  },

  async list(req, res, next) {
    try {
      const receipts = await receiptService.listReceipts(req.user.id);
      return res.status(200).json(receipts);
    } catch (error) {
      next(error);
    }
  },

  async getById(req, res, next) {
    try {
      const receipt = await receiptService.getReceipt(req.params.id, req.user.id);
      return res.status(200).json(receipt);
    } catch (error) {
      next(error);
    }
  },

  async downloadPdf(req, res, next) {
    try {
      const { buffer, filename } = await receiptDeliveryService.getReceiptPdf(req.params.id, req.user.id);
      return res
        .status(200)
        .set({
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
        })
        .send(buffer);
    } catch (error) {
      next(error);
    }
  },

  async email(req, res, next) {
    try {
      const result = await receiptDeliveryService.emailReceipt(req.params.id, req.user.id, req.body?.recipient_email, req.requestId);
      return res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  },
};
