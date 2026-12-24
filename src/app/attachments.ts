import type { ImagePart } from "./protocols";

const TEXT_EXT = /\.(txt|md|json|ts|tsx|js|jsx|css|csv|html|xml|yml|yaml|toml|py|rs|go|java|c|cpp|h|sh|ps1)$/i;

export function canReadAttachment(file: File) {
  return file.size <= 100_000 && (file.type.startsWith("text/") || TEXT_EXT.test(file.name));
}

// Keep the instruction once, ahead of the file data. File contents stay out of chat storage.
export async function attachmentPrompt(text: string, label: string, files: readonly File[]) {
  const parts = text ? [text, label] : [label];
  for (const file of files) {
    if (!canReadAttachment(file)) continue;
    try {
      const contents = (await file.text()).slice(0, 8_000);
      if (contents) parts.push("--- " + file.name + " ---\n" + contents);
    } catch {
      // The file may have been moved after selection. Its name is already in the label.
    }
  }
  return parts.join("\n\n");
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

// Downscale large photos so a chat does not carry multi-megabyte originals.
async function shrink(file: File): Promise<string> {
  try {
    const bitmap = await createImageBitmap(file);
    const max = 1280;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    if (scale >= 1 && file.size <= 1_500_000) return readAsDataUrl(file);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return readAsDataUrl(file);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return readAsDataUrl(file);
  }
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
    if (images.length >= 4) break;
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
    item.length <= 2_000_000 && /^data:image\/(png|jpeg|gif|webp);base64,/.test(item)).slice(0, 4);
  return urls.length ? urls : undefined;
}

// A saved picture as a file again, for the message box.
export function imageFile(url: string, index: number): File {
  const [head, data] = url.split(",", 2), type = head.slice(5).split(";")[0];
  return new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], `image-${index + 1}.${type.split("/")[1]}`, { type });
}
