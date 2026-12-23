import { filterGuard } from "#seki/furui.js";
import { sentinelGuard } from "#seki/mihari.js";
import { matcherGuard } from "#seki/awase.js";
import { gateGuard } from "#seki/mon.js";
import { executorGuard } from "#seki/jikko.js";

export function createGuards() {
  return [filterGuard, sentinelGuard, matcherGuard, gateGuard, executorGuard];
}
