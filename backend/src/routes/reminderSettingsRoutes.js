import { Router } from "express";

import { reminderSettingsController } from "../controllers/reminderSettingsController.js";
import { authMiddleware } from "../middlewares/authMiddleware.js";
import { readOnlyDemoMiddleware } from "../middlewares/readOnlyDemoMiddleware.js";

const router = Router();

router.use(authMiddleware);

router.get("/", reminderSettingsController.get);
router.put("/", readOnlyDemoMiddleware, reminderSettingsController.update);

export default router;
