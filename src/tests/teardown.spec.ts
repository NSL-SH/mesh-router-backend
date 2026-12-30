import { after } from "mocha";
import { closeRedisClient } from "../redis/redisClient.js";
import { closeMongo } from "../store/mongo.js";

// Root hook (top level, outside any describe): runs once after every spec file. The
// Redis and MongoDB clients are shared singletons that a spec may reopen after another closed
// them, so the last open connection would keep mocha alive after the run. Closing them here
// lets the process exit on its own, without --exit.
after(async () => {
  await closeRedisClient();
  await closeMongo();
});
