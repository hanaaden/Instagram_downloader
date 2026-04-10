import { Router } from "express";
import {
  InstaController,
  DownloadController,
  ProxyController
} from "../controllers/insta.controller";

const router = Router();

router.post("/insta", InstaController);
router.get("/download", DownloadController);
router.get("/proxy", ProxyController);

export default router;