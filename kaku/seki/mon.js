export async function gateGuard(frame, next) {
  const cmd = frame.cmd;
  if (!cmd) return;
  const p = cmd.policy;
  const { loader, stores, config } = frame.runtime;

  const isPublic = stores?.botMode?.isPublic?.() ?? true;
  if (!isPublic && !frame.isOwner && !frame.fromMe) {
    return;
  }

  const activeBotName = frame.sock?.user?.name || config.botName;
  if (stores?.botLock?.isLocked?.(activeBotName)) {
    if (!(frame.isOwner && frame.alias === "unlock")) {
      return;
    }
  }

  if (loader.isDisabled(cmd.id) && !frame.isOwner) {
    return frame.note(`${cmd.id} is currently disabled.`);
  }
  if (p.ownerOnly && !frame.isOwner) {
    return frame.err("Owner access only.");
  }
  if (p.groupOnly && !frame.isGroup) {
    return frame.note("Group chats only.");
  }
  if (p.privateOnly && frame.isGroup) {
    return frame.note("Private chats only.");
  }
  if (p.adminOnly && frame.isGroup && !frame.isAdmin && !frame.isOwner) {
    return frame.err("Group admins only.");
  }
  if (p.botAdminOnly && frame.isGroup && !frame.isBotAdmin) {
    return frame.note("Promote bot to admin first.");
  }

  if (!frame.isOwner && p.cooldownMs > 0) {
    const key = `${cmd.id}:${frame.digits || frame.sender}`;
    const now = Date.now();
    const until = stores.caches.cooldowns.get(key) || 0;
    if (now < until) {
      const sec = Math.ceil((until - now) / 1000);
      return frame.note(`Please wait ${sec}s before using ${frame.prefix}${frame.alias} again.`);
    }
    stores.caches.cooldowns.set(key, now + p.cooldownMs);
  }

  await next();
}
