import {
  DEFAULT_HEADERS,
  ILOVEIMG_ORIGIN,
  UPSCALE_PAGE_URL,
  getIloveimgSession,
  uploadImage,
  generateSp,
  upscaleImage
} from "../../scrape/iloveimg.js";

export function detectImageMeta(buffer) {
  if (!buffer || buffer.length < 4) return { mimeType: "image/jpeg", ext: "jpg" };
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mimeType: "image/png", ext: "png" };
  }
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { mimeType: "image/webp", ext: "webp" };
  }
  return { mimeType: "image/jpeg", ext: "jpg" };
}

export {
  DEFAULT_HEADERS,
  ILOVEIMG_ORIGIN,
  UPSCALE_PAGE_URL,
  getIloveimgSession,
  uploadImage,
  generateSp,
  upscaleImage
};
