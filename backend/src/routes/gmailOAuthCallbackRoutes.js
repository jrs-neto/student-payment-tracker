import { Router } from "express";
import { gmailConnectionController } from "../controllers/gmailConnectionController.js";

const router = Router();

console.log("[GMAIL CALLBACK] Router carregado:", import.meta.url);

router.get(
  "/callback",
  (req, res, next) => {
    console.log("[GMAIL CALLBACK] Rota pública alcançada:", req.originalUrl);
    next();
  },
  gmailConnectionController.callback,
);

export default router;
