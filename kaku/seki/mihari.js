export async function sentinelGuard(frame, next) {
  if (frame.isGroup && frame.runtime?.adapters?.roomOps) {
    const handled = await frame.runtime.adapters.roomOps.inspect(frame);
    if (handled) return;
  }
  await next();
}
