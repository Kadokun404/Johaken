import path from "node:path";

const DEFAULT_ROOT = path.resolve(import.meta.dirname, "..", "..");

export function createDirs(rootDir = DEFAULT_ROOT) {
  const root = path.resolve(rootDir);
  const data = path.join(root, "kiroku");

  return {
    root,
    commands: path.join(root, "waza"),
    data,
    auth: path.join(data, "ninsho"),
    db: path.join(data, "tana"),
    cache: path.join(data, "ichiji"),
    viewOnceCache: path.join(data, "ichiji", "viewonce"),
    trash: path.join(data, "gomi"),
    archive: path.join(root, "archive"),
    archiveIndexFile: path.join(data, "tana", "archive.json"),
    pairingFile: path.join(data, "tsunagi.txt"),
    botModeFile: path.join(data, "jotai.json"),
    lockFile: path.join(data, "fuin.json"),
    ytCookiesFile: path.join(data, "shoko.txt"),
    assets: path.join(root, "kaku", "hyomen"),
    defaultThumbFile: path.join(root, "kaku", "hyomen", "mokuroku.jpg"),
    squareThumbFile: path.join(root, "kaku", "hyomen", "kamon.jpg"),
    portraitThumbFile: path.join(root, "kaku", "hyomen", "tate.jpg"),
    customThumbFile: path.join(data, "monsho.jpg"),
    backups: path.join(data, "hokan")
  };
}
