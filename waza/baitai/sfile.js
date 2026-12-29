import { tone } from "#hyomen/hibiki.js";
import {
  MAX_BYTES,
  isSfileUrl,
  searchSfile,
  getSfileDownload,
  downloadFile
} from "#hashi/sfile.js";

const MAX_RESULTS = 5;
const QR_LABEL = "Want to download this file?";
const ID_RE = /^[A-Za-z0-9]{6,}$/;

function fileLine(f) {
  return tone.pairs(
    [
      ["Name", f.title],
      ...(f.size ? [["Size", f.size]] : []),
      ...(f.date ? [["Date", f.date]] : []),
      ...(f.uploader ? [["Uploader", f.uploader]] : [])
    ],
    8
  );
}

async function sendDownload(frame, id) {
  void frame.react("⏳").catch(() => {});
  try {
    const info = await getSfileDownload(`https://sfile.co/${id}`);
    if (info.sizeBytes > MAX_BYTES) throw new Error("File is larger than the 1 GB limit");
    const file = await downloadFile(info);
    await frame.sendDoc(file.buffer, {
      fileName: file.filename,
      mimetype: file.mimetype,
      caption: `${info.title}${info.size ? ` · ${info.size}` : ""}`
    });
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err?.message || "Download failed.");
  }
}

async function sendConfirm(frame, info) {
  const id = info.id;
  const sheet = frame
    .sheet()
    .title("sfile.co")
    .body(info.title)
    .footer(fileLine(info))
    .replyButton(QR_LABEL, `${frame.prefix}${frame.alias} dl ${id}`)
    .urlButton("Open", info.url);
  return sheet.send(`${info.title}\n\n${fileLine(info)}`);
}

async function sendResults(frame, data) {
  const top = data.results.slice(0, MAX_RESULTS);
  const cmd = `${frame.prefix}${frame.alias}`;
  const lines = top
    .map((f, i) => `${i + 1}. ${f.title}\n   ${[f.size, f.date].filter(Boolean).join(" • ") || "sfile.co"}`)
    .join("\n");

  const rows = top.map((f, i) => ({
    header: f.size || "sfile.co",
    title: `${i + 1}. ${f.title}`.slice(0, 24),
    description: [f.title, f.size, f.date].filter(Boolean).join(" · ").slice(0, 72),
    id: `${cmd} dl ${f.id}`
  }));

  const sheet = frame
    .sheet()
    .title("sfile.co")
    .body(`"${data.query}" · ${top.length} of ${data.total} results`)
    .footer(lines)
    .select("Download File", [{ title: `Results (${top.length})`, rows }]);

  return sheet.send(`sfile.co\n\n${lines}`);
}

const yuzuken = async (frame) => {
  const args = frame.args.map((a) => String(a || "").trim()).filter(Boolean);
  if (!args.length) {
    return frame.note(`Usage: ${frame.prefix}${frame.alias} <query | sfile.co link>`);
  }

  // quick-reply tap: "<cmd> dl <id>"
  if (args[0].toLowerCase() === "dl" && ID_RE.test(args[1] || "")) {
    return sendDownload(frame, args[1]);
  }

  const linkArg = args.find((a) => isSfileUrl(a));
  void frame.react("⏳").catch(() => {});
  try {
    if (linkArg) {
      const info = await getSfileDownload(linkArg);
      await sendConfirm(frame, info);
    } else {
      const data = await searchSfile(args.join(" "), { limit: MAX_RESULTS });
      if (!data.results.length) {
        await frame.react("❌").catch(() => {});
        return frame.note("No files found.");
      }
      await sendResults(frame, data);
    }
    await frame.react("✅").catch(() => {});
  } catch (err) {
    await frame.react("❌").catch(() => {});
    return frame.err(err?.message || "sfile request failed.");
  }
};

yuzuken.menu = true;
yuzuken.meta = {
  id: "media.sfile",
  name: "Sfile",
  cmd: ["sfile", "sf"],
  desc: "Search sfile.co by query or resolve a file link; tap \"Want to download this file?\" to receive it",
  category: "media",
  usage: "{p}sfile <query | link>",
  guide: [
    ["{p}sfile <query>", "Search sfile.co (5 cards, each with a quick reply to download)"],
    ["{p}sfile <link>", "Show file info with a quick reply to download and send it"]
  ],
  examples: ["{p}sfile minecraft", "{p}sfile https://sfile.co/SyuDT1UEruH"]
};
yuzuken.policy = { cooldownMs: 3000 };

export default yuzuken;
