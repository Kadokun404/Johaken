import apk from "../../scrape/apkpure.js";
import ucs from "../../scrape/ucshare.js";
import xh from "../../scrape/xhamster.js";
import * as pinMod from "../../scrape/pinterest.js";
import * as xnxxMod from "../../scrape/xnxx.js";
import * as phMod from "../../scrape/pornhub.js";
import * as sfileMod from "../../scrape/sfile.js";
import * as threadsMod from "../../scrape/threads.js";
import * as lensMod from "../../scrape/lens.js";
import * as deezerMod from "../../scrape/deezer.js";
import * as iloveimgMod from "../../scrape/iloveimg.js";
import y2mate from "../../scrape/y2mate.js";

function makeCallable(fn, props = {}) {
  const wrapper = (...args) => fn(...args);
  for (const [key, val] of Object.entries(props)) {
    if (key === "default" || key === "name" || key === "length" || key === "prototype") continue;
    wrapper[key] = val;
  }
  return wrapper;
}

const pin = makeCallable(pinMod.scrapePinterest, {
  ...pinMod,
  dl: pinMod.downloadPin,
  pin: pinMod.getPin,
  video: pinMod.searchVideos,
  stalk: pinMod.stalkUser,
  board: pinMod.getBoard,
  users: pinMod.searchUsers,
  boards: pinMod.searchBoards,
  suggest: pinMod.searchSuggestions
});

const xnxx = makeCallable(xnxxMod.scrapeXnxx, {
  ...xnxxMod,
  search: xnxxMod.searchVideos,
  video: xnxxMod.getVideo,
  cat: xnxxMod.searchByCategory,
  categories: xnxxMod.getCategories,
  hot: xnxxMod.getHot,
  trending: xnxxMod.getTrending,
  stalk: xnxxMod.stalkProfile,
  pornstars: xnxxMod.getPornstars
});

const ph = makeCallable(phMod.scrapePornhub, {
  ...phMod,
  dl: phMod.phdl,
  search: phMod.searchVideos,
  tag: phMod.searchByTag,
  video: phMod.getVideo,
  hls: phMod.resolveHlsPlaylist,
  buffer: phMod.downloadVideoBuffer
});

const phdl = makeCallable(phMod.phdl, {
  ...phMod,
  dl: phMod.phdl,
  video: phMod.getVideo,
  buffer: phMod.downloadVideoBuffer,
  hls: phMod.resolveHlsPlaylist,
  search: phMod.searchVideos,
  tag: phMod.searchByTag
});

const sfile = makeCallable(sfileMod.scrapeSfile, {
  ...sfileMod,
  search: sfileMod.searchSfile,
  dl: sfileMod.getSfileDownload,
  get: sfileMod.getSfileDownload
});

const threads = makeCallable(threadsMod.scrapeThreads, {
  ...threadsMod
});

const lens = makeCallable(lensMod.searchLens, {
  ...lensMod,
  byUrl: lensMod.lensByUrl,
  byBuffer: lensMod.lensByBuffer,
  visualByUrl: lensMod.visualSearchByUrl,
  visualByBuffer: lensMod.visualSearchByBuffer
});

const deezer = makeCallable(deezerMod.scrapeDeezer, {
  ...deezerMod,
  search: deezerMod.searchDeezer,
  track: deezerMod.getTrack,
  album: deezerMod.getAlbum,
  playlist: deezerMod.getPlaylist,
  artist: deezerMod.getArtist
});

const hd = makeCallable(iloveimgMod.upscaleImage, {
  ...iloveimgMod,
  upscale: iloveimgMod.upscaleImage
});

export const SCRAPE_GLOBALS = Object.freeze({
  apk,
  ucs,
  xh,
  xhamster: xh,
  pin,
  pinterest: pin,
  xnxx,
  ph,
  pornhub: ph,
  phdl,
  sfile,
  threads,
  lens,
  deezer,
  hd,
  iloveimg: hd,
  y2mate,
  scrape: Object.freeze({
    apk,
    ucs,
    xh,
    pin,
    xnxx,
    ph,
    sfile,
    threads,
    lens,
    deezer,
    hd,
    y2mate
  })
});

export function installScrapeGlobals(target = globalThis) {
  for (const [key, val] of Object.entries(SCRAPE_GLOBALS)) {
    target[key] = val;
  }
  return SCRAPE_GLOBALS;
}
