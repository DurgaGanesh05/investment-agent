import express from "express";
import cors from "cors";
import { env } from "./config/env.js";
import healthRouter from "./routes/healthRoutes.js";
import researchRouter from "./routes/researchRoutes.js";
import financialRouter from "./routes/financialRoutes.js";
import { corsOptions } from "./config/cors.js";
import { requestIdMiddleware } from "./middleware/requestId.js";
import { httpLoggerMiddleware } from "./middleware/httpLogger.js";
import { notFoundHandler } from "./middleware/notFound.js";
import { errorHandler } from "./middleware/errorHandler.js";

const app = express();

app.set("trust proxy", env.trustProxy);
app.use(requestIdMiddleware);
app.use(httpLoggerMiddleware);
app.use(cors(corsOptions));
app.use(express.json({ limit: "10kb" }));

app.use("/", healthRouter);
app.use("/", researchRouter);
app.use("/", financialRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
