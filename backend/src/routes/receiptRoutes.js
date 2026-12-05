import { Router } from "express";

import { receiptController } from "../controllers/receiptController.js";
import { authMiddleware } from "../middlewares/authMiddleware.js";
import { readOnlyDemoMiddleware } from "../middlewares/readOnlyDemoMiddleware.js";

const router = Router();

router.use(authMiddleware);
router.post("/", readOnlyDemoMiddleware, receiptController.create);
router.get("/", receiptController.list);
router.get("/:id/pdf", receiptController.downloadPdf);
router.post("/:id/email", readOnlyDemoMiddleware, receiptController.email);
router.get("/:id", receiptController.getById);

export default router;
