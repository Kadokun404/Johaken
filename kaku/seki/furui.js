export async function filterGuard(frame, next) {
  const { rawMessage, jid, kind, runtime } = frame;
  if (!rawMessage?.message || !jid) return;
  if (jid === "status@broadcast" || jid.endsWith("@broadcast")) return;
  if (!kind || kind === "protocolMessage" || kind === "senderKeyDistributionMessage") return;

  const isPublic = runtime.stores?.botMode?.isPublic?.() ?? true;
  const activeBotName = frame.sock?.user?.name || runtime.config.botName;
  const locked = runtime.stores?.botLock?.isLocked?.(activeBotName) ?? false;

  if (frame.fromMe) {
    if (frame.isSelfFrame) return;
    if (isPublic && !runtime.config.selfMode) return;
  } else if (frame.isSelfFrame) {
    return;
  }

  // Self mode: ignore all non-owner and non-fromMe messages
  if (!isPublic && !frame.isOwner && !frame.fromMe) return;

  // Lock mode fast-path: ignore all non-owner traffic immediately
  if (locked && !frame.isOwner) return;

  // Silently ignore private chats from non-owners
  if (!frame.isGroup && !frame.isOwner) {
    runtime.log.info(`drop dm · ${frame.digits || frame.jid} (${frame.pushName})`);
    return;
  }

  await next();
}
