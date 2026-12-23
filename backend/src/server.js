import app from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./utils/logger.js";
import { attachProcessLifecycle } from "./utils/processLifecycle.js";

const server = app.listen(env.port, () => {
  logger.info("server_started", {
    port: env.port,
    nodeEnv: env.nodeEnv
  });
});

attachProcessLifecycle({ server });
