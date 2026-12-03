/**
 * Вложения рапорта, которые браузер присылает как data URL.
 *
 * Файлы сжимаются в браузере до JPEG, поэтому сервер получает небольшие
 * base64-строки в JSON — отдельный multipart-парсер не нужен. Здесь они
 * проверяются и превращаются в буферы для отправки в Discord.
 */
export const MAX_FILES = 4;
export const MAX_FILE_BYTES = 2_500_000;
export const MAX_TOTAL_BYTES = 7_000_000;

const ALLOWED_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp"
};

const safeName = (name, fallback, extension) => {
  const base = String(name || "")
    .replace(/\.[^.]+$/, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || fallback}.${extension}`;
};

/**
 * @param {Array<string|{name?: string, dataUrl?: string}>} raw
 * @returns {{files: Array<{name: string, contentType: string, data: Buffer}>, skipped: number}}
 */
export function decodeDataUrlFiles(raw) {
  const list = Array.isArray(raw) ? raw.slice(0, MAX_FILES) : [];
  const files = [];
  let skipped = 0;
  let total = 0;

  list.forEach((entry, index) => {
    const dataUrl = typeof entry === "string" ? entry : entry?.dataUrl;
    const match = /^data:([\w/+.-]+);base64,([a-z0-9+/=\s]+)$/i.exec(String(dataUrl || ""));

    if (!match) {
      skipped += 1;
      return;
    }

    const contentType = match[1].toLowerCase();
    const extension = ALLOWED_TYPES[contentType];
    if (!extension) {
      skipped += 1;
      return;
    }

    const data = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
    if (!data.length || data.length > MAX_FILE_BYTES || total + data.length > MAX_TOTAL_BYTES) {
      skipped += 1;
      return;
    }

    total += data.length;
    files.push({
      name: safeName(entry?.name, `photo-${index + 1}`, extension),
      contentType,
      data
    });
  });

  return { files, skipped };
}
