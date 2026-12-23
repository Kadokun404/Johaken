import { renderManual } from "#hyomen/annai.js";

export async function executorGuard(frame) {
  const cmd = frame.cmd;
  if (!cmd) return;

  if (frame.args[0] === "-h" || frame.args[0] === "--help") {
    const manual = renderManual(cmd, frame.prefix);
    return frame.reply(manual.footer, { head: manual.head });
  }

  const started = performance.now();
  try {
    await cmd.run(frame);
    const ms = Math.round(performance.now() - started);
    frame.runtime.log.info(
      `cmd ${frame.prefix}${frame.alias} -> ${cmd.id} (${ms}ms) · ${frame.digits || frame.jid}`
    );
  } catch (err) {
    frame.runtime.log.error(`${cmd.id}: ${err.message}`);
    try {
      await frame.err(err.message || "unexpected error.");
    } catch {
      // Ignore secondary send errors
    }
  }
}
