// Launch sniper with a rug filter: buys young pump.fun launches whose opening
// tape is clean and exits fast. See strategy.ts for the rules.
//
// Runs on Node 22.18+ with no dependencies: `node main.ts` speaks
// agent-fun/replay/v2 on stdin/stdout through vendor/makefun-bot.ts.
// The entrypoint prefers MAKEFUN_OUTPUT_DIR over MAKEFUN_BOT_DIR for any output
// it writes, and resolves every input relative to this script, never the cwd.

import { runBot } from "./vendor/makefun-bot.ts";
import { createStrategy } from "./strategy.ts";

// One strategy for the whole run: its coin book lives across batches, so it
// must be created once here, never inside onBatch.
const strategy = createStrategy();

await runBot({
  onBatch(state, batch) {
    return strategy.onBatch(state, batch);
  },
});
