import { Router } from "express";
import { postResearch } from "../controllers/researchController.js";
import { researchRateLimiter } from "../middleware/rateLimiter.js";
import { validateResearchRequest } from "../middleware/validateResearchRequest.js";

const researchRouter = Router();

researchRouter.post("/research", researchRateLimiter, validateResearchRequest, postResearch);

export default researchRouter;
