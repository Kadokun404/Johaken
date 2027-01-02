# yuzuken

minimalist, footer-first whatsapp engine built on node.js 22+ esm and baileys v7.  
owner: **Johaken**  
ultra-minimalist single-dot romaji layout; code, UI copy, manuals, and logs stay in minimalist english.

## layout

```text
yuzuken/
├── hajime.js            entrypoint & graceful shutdown
├── banjin.json          pm2 ecosystem config
├── kaku/                engine internals (settei, shinzou, kura, hyomen, tsushin, seki, hashi, dogu, kensa)
├── scrape/              pure-fetch standalone scrapers
├── waza/                27 *.js plugins (kihon, chie, baitai, heya, ne)
├── kiroku/              runtime state (ninsho, tana, ichiji, gomi, hokan, jotai.json, fuin.json)
└── archive/             soft-deleted files created by `file del` (recoverable via `file restore`)
```

## setup

```bash
npm install
cp .env.example .env
# configure BOT_PHONE and OWNER_NUMBERS
npm start
```

run under pm2:

```bash
pm2 start banjin.json
pm2 save
```

## display modes

switch at runtime with `.style mode <ad|footer|card|plain>` or `.reply custom -a | -d | default` (owner only):

- `ad` *(default)* — footer-first `interactiveMessage` (`body` + `footer` + `nativeFlowMessage`) with verified quoted `orderMessage` HD square thumbnail (`.menu` keeps its 16:9 banner + `single_select` dropdown).
- `footer` — minimal `body.text` label, main output inside `interactiveMessage.footer.text`, optional native flow button (`single_select` on `.menu`).
- `card` — `extendedTextMessage` link preview card with plain fallback.
- `plain` — clean plain text message.

## commands (43)

| category | id | aliases | note |
| :--- | :--- | :--- | :--- |
| `main` | `base.menu` | `menu`, `help`, `m`, `guide` | browse groups, `.guide [group \| cmd \| all]`, `all`, or `-t` plain |
| `main` | `base.ping` | `ping`, `status`, `sys`, `mem` | latency, uptime, heap, host ram |
| `main` | `base.runtime` | `runtime`, `uptime`, `rt` | bot uptime, host uptime, and runtime environment |
| `main` | `base.memory` | `memory`, `ram`, `rss` | node.js heap, rss, and host ram usage |
| `main` | `base.os` | `os`, `spec`, `host` | host os, cpu, memory, and disk specs |
| `main` | `base.meta` | `info`, `whoami`, `roominfo` | sender or group details |
| `ai` | `intel.ask` | `ai`, `ask`, `chat`, `g`, `gemini` | keyless gemini web sessions, `vn` voice note, `--rich`, `-e`/`-r` export/import, `reset` |
| `downloader` | `media.yt` | `play`, `yt`, `ytv`, `ytmp4`, `yts`, `shorts` | youtube search & audio/video/shorts with 3-layer cache |
| `downloader` | `media.track` | `music`, `spotify`, `sp` | deezer, itunes, spotify oembed |
| `downloader` | `media.pin` | `pin` | 20 HD Pinterest photos as one album with bookmark dedupe |
| `downloader` | `media.deezer` | `deezer`, `dz` | deezer track/album/playlist/artist lookup & 30s MP3 preview |
| `downloader` | `media.y2mate` | `y2mate`, `ym`, `ytdl` | youtube MP4 (up to 1080p) & MP3 via y2mate.sbs |
| `downloader` | `media.threads` | `threads`, `tsdl`, `th`, `tdl` | download Threads photos, videos, or mixed carousels as a WhatsApp album |
| `media` | `media.webp` | `sticker`, `s`, `toimg` | png/image ↔ 512×512 webp sticker |
| `media` | `media.hd` | `hd`, `upscale`, `remini` | AI upscale images 2x or 4x via iloveimg.com |
| `media` | `media.viewonce` | `rvo`, `avo`, `antiviewonce`, `vv` | cache & reveal view-once media (manual reply or auto-reveal) |
| `media` | `media.xhamster` | `xh`, `xhamster` | xhamster video metadata/streams (1080p HLS & direct MP4) or search |
| `tools` | `media.cat` | `cat`, `readfile`, `viewdoc` | preview code/text with Copy button or resend docs/media natively |
| `tools` | `media.tourl` | `tourl`, `upload` | upload media/files to `cloud.kadokun.tech` with SHA-256 buffer cache & Copy button |
| `tools` | `tools.lens` | `lens`, `googlelens`, `glens` | 5-card visual search carousel (thumbnails + Copy) & Google Lens link |
| `tools` | `tools.fetch` | `f`, `fetch` | fetch URL (arg or reply) and respond by type (image/video/audio/JSON/text/file) |
| `tools` | `tools.form` | `form`, `survey` | native interactive multi-step forms (`demo`, `feedback`, `poll`, `order`, inline builder, or `-j` JSON) |
| `tools` | `tools.pay` | `pay`, `paycancel`, `batal` | interactive order form & GoPay QRIS payment with auto polling & receipt |
| `group` | `room.join` | `join` | join via invite link + approval tracker |
| `group` | `room.greet` | `welcome`, `greet` | join/leave templates |
| `group` | `room.nolink` | `antilink`, `nolink` | delete default, optional 3-strike auto-kick / kick / warn |
| `group` | `room.antidelete` | `antidel`, `antidelete`, `ad` | recover & repost deleted text and media messages (per-chat or global) |
| `group` | `room.manage` | `room`, `group`, `hidetag`, `tagall`, `kick`, `promote`, `demote` | room moderation |
| `owner` | `root.prefix` | `prefix` | owner multi-prefix + bypass prefix; users require default `.` |
| `owner` | `root.mode` | `self`, `public`, `lock`, `unlock`, `mode` | persistent self/public & lock/unlock (no-prefix) |
| `owner` | `root.reply` | `reply`, `rep` | manage custom reply (`custom -a`, `custom -d`) or plain `default` (no orderMessage/thumbnail) |
| `owner` | `root.backup` | `backup`, `bk`, `zip` | create & send zip backups (`code`, `db`, `full`, `auth`, `list`, `get`, `clean`) |
| `owner` | `root.cmdctl` | `plugin`, `plugins`, `pl`, `cmd`, `cmds`, `mod` | `yuzuken.meta` plugin manager (`-a` auto-adapts foreign plugins, `-c`/`--adapt`, `--raw`, `-d`, `-g`/`-t`, `-r`, `-p`, `info`, `list`, `reload`, `restore`) |
| `owner` | `root.file` | `file`, `files`, `fs`, `fm` | root file manager (`ls`, `cat`, `get`, `add`/`-a`, `replace`/`-r`, `mv`/`rename`, `cp`, `mkdir`, `del`/`-d` → `archive/`, `archive`, `restore`, `empty`) |
| `owner` | `root.style` | `style`, `theme` | surface mode, menu thumbnail (`style thumb`), & preview metadata |
| `owner` | `root.git` | `git` | git manager (`status`, `pull` with auto PM2 restart reply, `pull -n/-f`, `fetch`, `log`, `diff`, `branch`, `push`) |
| `owner` | `root.swgc` | `swgc`, `upswgc`, `uoswgc` | upload WhatsApp group status (colored text, image, video, VN, sticker), supports invite links (hidden from menu) |
| `owner` | `root.code` | `gc`, `getcode` | inspect/export/resend any replied message (`-r [jid]`, `-f` JSON file, `-t` raw JSON, `-h`) |
| `owner` | `root.run` | `run` | execute JSON relay payloads or JS/eval code from reply, `.json`/`.js` file, or inline |
| `owner` | `root.sys` | `$`, `!`, `!!`, `eval` | owner shell exec and sync/async eval (hidden from menu) |
| `owner` | `root.restart` | `restart`, `reboot` | restart bot (`wait...` → `im back, let's play together!`) (hidden from menu) |

## plugin format

drop a `*.js` file inside `waza/<category>/`, attach a `.js` document with caption `plugin -a`, or reply to plugin code with `plugin -a [name] [-r]`:

```js
const yuzuken = async (frame) => {
  return frame.reply("Hello!", { head: "Hi" });
};

yuzuken.menu = true; // set false to hide from .menu / .menu guide
yuzuken.meta = {
  name: "Hello",
  cmd: ["hello", "hi"],
  desc: "Say hello",
  category: "base",
  usage: "{p}hello"
};

export default yuzuken;
```

## scripts

```bash
npm run check:imports
npm run smoke
npm test
```

> note: `g vn` voice notes require `ffmpeg`. `.play`/`.yt`/`.ytv`/`.shorts` fetch directly from `youtube.com` only (no third-party fallback) with 3-layer cache and native Cloudflare WARP SOCKS5 proxy support (`YT_WARP_PROXY=socks5://127.0.0.1:40000` or auto-detected `127.0.0.1:40000`; set `YT_WARP_AUTO=0` to disable auto-detect, optional `YT_PROXY_URL` or `YT_COOKIES_FILE` in `.env`). ai works out of the box via keyless gemini web sessions; `GEMINI_API_KEY` or `AI_API_KEY` in `.env` are optional overrides.
