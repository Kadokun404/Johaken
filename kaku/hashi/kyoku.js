import { tone } from "#hyomen/hibiki.js";

const SPOTIFY_RE = /^https?:\/\/(?:open\.)?spotify\.com\/(track|album|playlist)\/[A-Za-z0-9]+/i;

export class TracksAdapter {
  #youtube;

  constructor({ youtube }) {
    this.#youtube = youtube;
  }

  async spotifyMeta(url) {
    const clean = String(url || "").trim();
    const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(clean)}`);
    if (!res.ok) throw new Error(`spotify oembed http ${res.status}`);
    const data = await res.json();
    return {
      source: "spotify",
      title: data.title || "track",
      artist: data.author_name || "",
      album: "",
      duration: "",
      url: clean,
      previewUrl: null
    };
  }

  async deezer(query, limit = 5) {
    const res = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${limit}`);
    if (!res.ok) throw new Error(`deezer http ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.data) || !data.data.length) return [];
    return data.data.map((t) => ({
      source: "deezer",
      title: t.title,
      artist: t.artist?.name || "unknown",
      album: t.album?.title || "",
      duration: tone.uptime(t.duration || 0),
      url: t.link || "",
      previewUrl: t.preview || null
    }));
  }

  async itunes(query, limit = 5) {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=${limit}`
    );
    if (!res.ok) throw new Error(`itunes http ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.results) || !data.results.length) return [];
    return data.results.map((t) => ({
      source: "itunes",
      title: t.trackName,
      artist: t.artistName || "unknown",
      album: t.collectionName || "",
      duration: tone.uptime(Math.round((t.trackTimeMillis || 0) / 1000)),
      url: t.trackViewUrl || "",
      previewUrl: t.previewUrl || null
    }));
  }

  async search(query, limit = 5) {
    const clean = String(query || "").trim();
    if (!clean) return [];
    if (SPOTIFY_RE.test(clean)) return [await this.spotifyMeta(clean)];
    try {
      const hit = await this.deezer(clean, limit);
      if (hit.length) return hit;
    } catch {
      // Fall back to iTunes
    }
    return this.itunes(clean, limit);
  }

  async audio(track) {
    const q = [track.artist, track.title].filter(Boolean).join(" - ");
    try {
      const items = await this.#youtube.search(q, 1);
      if (items[0]) {
        const res = await this.#youtube.audio(items[0].url, items[0].title || track.title);
        return { ...res, preview: false };
      }
    } catch {
      // Fall back to official 30s preview
    }

    if (track.previewUrl) {
      const res = await fetch(track.previewUrl);
      if (res.ok) {
        return {
          buffer: Buffer.from(await res.arrayBuffer()),
          mimetype: "audio/mpeg",
          cached: false,
          preview: true
        };
      }
    }

    throw new Error("full audio unavailable (install yt-dlp & ffmpeg).");
  }
}
