import type { ImagePart } from "./protocols";

// A file of a message. Only its name is known when the content is not text.
export interface AttachedFile { name: string; text?: string }

const TEXT_EXT = /\.(txt|md|json|ts|tsx|js|jsx|css|csv|html|xml|yml|yaml|toml|py|rs|go|java|c|cpp|h|sh|ps1|log|ini|cfg|conf|sql|php|rb|kt|swift|cs|lua|vue|svelte|scss|bat|cmd|tsv|srt|jsonl|ndjson|ipynb|mjs|cjs|mts|cts|less|sass|dart|r|rmd|hpp|hh|cc|cxx|m|mm|scala|pl|pm|ex|exs|erl|hs|clj|zig|nim|groovy|gradle|tf|hcl|proto|graphql|gql|prisma|astro|svg|rst|adoc|tex|bib|diff|patch|properties|editorconfig|gitignore|gitattributes|dockerignore|psm1|psd1|csproj|sln|vtt|po)$/i;
const TEXT_NAME = /^(Dockerfile|Containerfile|Makefile|CMakeLists\.txt|Jenkinsfile|Procfile|Gemfile|Rakefile|LICENSE|README|CHANGELOG)$/i;

export function canReadAttachment(file: File) {
  return file.size <= 200_000 && (file.type.startsWith("text/") || TEXT_EXT.test(file.name) || TEXT_NAME.test(file.name));
}

// Old Windows programs still save text without Unicode. Cyrillic letters stand next to each other there,
// accents of western languages stand alone. Undefined when it is not text at all.
export function decodeText(data: Uint8Array): string | undefined {
  const mark = data[0] === 0xff && data[1] === 0xfe ? "utf-16le" : data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : undefined;
  let text: string;
  if (mark) text = new TextDecoder(mark).decode(data);
  else try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); }
  catch {
    let high = 0, together = 0;
    for (let i = 0; i < data.length; i++) if (data[i] >= 0xc0) { high++; if (data[i - 1] >= 0xc0 || data[i + 1] >= 0xc0) together++; }
    text = new TextDecoder(together * 2 > high ? "windows-1251" : "windows-1252").decode(data);
  }
  return text.includes("\0") ? undefined : text;
}

export async function readAttachments(files: readonly File[]): Promise<AttachedFile[]> {
  return Promise.all(files.map(async file => {
    // The file may have been moved after selection. Its name still goes along.
    const text = canReadAttachment(file) ? await file.arrayBuffer().then(data => decodeText(new Uint8Array(data)) ?? "", () => "") : "";
    return { name: file.name, ...(text && { text }) };
  }));
}

export const FILES_ROOM = 120_000;

// Keep the instruction once, ahead of the file data. The model is told when a file did not fit.
export function attachmentPrompt(text: string, label: string, files: readonly AttachedFile[], room = FILES_ROOM) {
  const parts = text ? [text, label] : [label];
  for (const file of files) {
    if (!file.text) continue;
    const part = file.text.slice(0, Math.max(0, room));
    room -= part.length;
    parts.push("--- " + file.name + " ---\n" + part + (part.length < file.text.length
      ? `\n[Only the first ${part.length} of ${file.text.length} characters of this file are here]` : ""));
  }
  return parts.join("\n\n");
}

// The text of a sent message with its files, as the model gets it again.
export function resentPrompt(text: string, label: string, files: readonly AttachedFile[] | undefined, room = FILES_ROOM) {
  return attachmentPrompt(text, files ? label : label + "\n[The contents of these files are not stored any more, only their names]", files ?? [], room);
}

// The names are stored with the chat, the contents in a database of their own.
export function readFileNames(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const names = value.filter((item): item is string => typeof item === "string" && !!item).map(name => name.slice(0, 260)).slice(0, 50);
  return names.length ? names : undefined;
}

export const MAX_IMAGE_BYTES = 4_000_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function isImageAttachment(file: File) {
  return IMAGE_TYPES.has(file.type) && file.size <= MAX_IMAGE_BYTES;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

// JPEG has no transparency. Dark drawings get white behind them, light ones black.
export function backdrop(pixels: Uint8ClampedArray): string | undefined {
  let seen = 0, light = 0, clear = false;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3] / 255;
    if (alpha < 0.98) clear = true;
    seen += alpha;
    light += alpha * (0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]);
  }
  return clear ? seen && light / seen > 160 ? "#000" : "#fff" : undefined;
}

export const MAX_IMAGES = 4;

// Downscale large photos so a chat does not carry multi-megabyte originals.
async function shrink(file: File): Promise<string> {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file);
    const max = 1280;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    if (scale >= 1 && file.size <= 1_500_000) return readAsDataUrl(file);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return readAsDataUrl(file);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const behind = file.type === "image/jpeg" ? undefined : backdrop(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
    if (behind) {
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = behind;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return readAsDataUrl(file);
  } finally { bitmap?.close?.(); }
}

// Read every picked photo into base64 parts for the model. Oversized or
// unreadable files are skipped; their names still appear in the label.
export async function attachmentImages(files: readonly File[]): Promise<ImagePart[]> {
  const images: ImagePart[] = [];
  for (const file of files) {
    if (!isImageAttachment(file)) continue;
    try {
      const url = await shrink(file);
      const match = /^data:([^;]+);base64,(.*)$/s.exec(url);
      if (match) images.push({ mediaType: match[1], data: match[2] });
    } catch {
      // Moved file: the name in the label is all that remains.
    }
    if (images.length >= MAX_IMAGES) break;
  }
  return images;
}

export const imageDataUrl = (image: ImagePart) => `data:${image.mediaType};base64,${image.data}`;

export function toImagePart(url: string): ImagePart | undefined {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(url);
  return match ? { mediaType: match[1], data: match[2] } : undefined;
}

// Valid stored thumbnails only: bounded count and size, data URLs of known types.
export function readImages(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const urls = value.filter((item): item is string => typeof item === "string" &&
    item.length <= 2_000_000 && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(item)).slice(0, 4);
  return urls.length ? urls : undefined;
}

// Saved files and pictures as files again, for the message box.
export const asFile = (file: AttachedFile) => new File([file.text ?? ""], file.name);
export function imageFile(url: string, index: number): File {
  const [head, data] = url.split(",", 2), type = head.slice(5).split(";")[0];
  return new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], `image-${index + 1}.${type.split("/")[1]}`, { type });
}
