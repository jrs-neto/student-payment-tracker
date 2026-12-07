import express, { Router } from "express";

import { userProfileController } from "../controllers/userProfileController.js";
import { gmailConnectionController } from "../controllers/gmailConnectionController.js";
import { authMiddleware } from "../middlewares/authMiddleware.js";
import { readOnlyDemoMiddleware } from "../middlewares/readOnlyDemoMiddleware.js";
import { userProfileLimits } from "../services/userProfileService.js";

const router = Router();

router.use(authMiddleware);

router.get("/", userProfileController.get);
router.patch("/", readOnlyDemoMiddleware, userProfileController.patch);

router.get("/gmail", gmailConnectionController.get);
router.post("/gmail/connect", readOnlyDemoMiddleware, gmailConnectionController.connect);
router.delete("/gmail", readOnlyDemoMiddleware, gmailConnectionController.disconnect);

router.get("/avatar", userProfileController.getAvatar);

router.put(
  "/avatar",
  readOnlyDemoMiddleware,
  express.raw({ type: "*/*", limit: userProfileLimits.maxAvatarBytes }),
  userProfileController.putAvatar,
);

router.delete("/avatar", readOnlyDemoMiddleware, userProfileController.deleteAvatar);

export default router;
