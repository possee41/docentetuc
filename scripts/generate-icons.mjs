import sharp from "../node_modules/.pnpm/sharp@0.34.5/node_modules/sharp/lib/index.js";
import { mkdir, writeFile } from "node:fs/promises";

const ICON_SOURCE = "brand/docentetuc-icono-final.png";
const LOGO_SOURCE = "brand/docentetuc-logo-final.png";
const LIGHT_BACKGROUND = "#fbf7ff";

const alphaBounds = async (file) => {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let minX = info.width, minY = info.height, maxX = -1, maxY = -1;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      if (data[(y * info.width + x) * 4 + 3] > 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, minY, maxX, maxY, width: info.width, height: info.height };
};

const squareIcon = async () => {
  const bounds = await alphaBounds(ICON_SOURCE);
  const contentWidth = bounds.maxX - bounds.minX + 1;
  const contentHeight = bounds.maxY - bounds.minY + 1;
  const side = Math.min(bounds.width, bounds.height, Math.max(contentWidth, contentHeight) + 24);
  const centerX = (bounds.minX + bounds.maxX + 1) / 2;
  const centerY = (bounds.minY + bounds.maxY + 1) / 2;
  const left = Math.max(0, Math.min(bounds.width - side, Math.round(centerX - side / 2)));
  const top = Math.max(0, Math.min(bounds.height - side, Math.round(centerY - side / 2)));
  return sharp(ICON_SOURCE).extract({ left, top, width: side, height: side }).png().toBuffer();
};

const paddedLogo = async () => {
  const bounds = await alphaBounds(LOGO_SOURCE);
  const pad = 10;
  const left = Math.max(0, bounds.minX - pad);
  const top = Math.max(0, bounds.minY - pad);
  const width = Math.min(bounds.width - left, bounds.maxX - bounds.minX + 1 + pad * 2);
  const height = Math.min(bounds.height - top, bounds.maxY - bounds.minY + 1 + pad * 2);
  return sharp(LOGO_SOURCE).extract({ left, top, width, height }).png().toBuffer();
};

const png = async (source, size, background) => {
  let image = sharp(source).resize({ width: size, height: size, fit: "contain" });
  if (background) image = image.flatten({ background });
  return image.png().toBuffer();
};
const compositeOnCanvas = async (source, canvasSize, contentSize, background) => {
  const content = await sharp(source).resize({ width: contentSize, height: contentSize, fit: "contain" }).png().toBuffer();
  const offset = Math.round((canvasSize - contentSize) / 2);
  return sharp({ create: { width: canvasSize, height: canvasSize, channels: 4, background } })
    .composite([{ input: content, left: offset, top: offset }]).png().toBuffer();
};

const icon = await squareIcon();
const logo = await paddedLogo();
const logoMeta = await sharp(logo).metadata();
const logoWidth = Math.min(1200, logoMeta.width || 1200);
const logoHeight = Math.round((logoMeta.height || 274) * logoWidth / (logoMeta.width || 1200));
const logoImage = sharp(logo).resize({ width: logoWidth, withoutEnlargement: true });

await mkdir("public/brand", { recursive: true });
await mkdir("android/app/src/main/res/mipmap", { recursive: true });
await mkdir("android/app/src/main/res/mipmap-anydpi-v26", { recursive: true });
await mkdir("android/app/src/main/res/drawable-nodpi", { recursive: true });

// UI brand assets derived from the approved original PNGs (never redrawn as SVG).
const logoPng = await logoImage.clone().png().toBuffer();
await writeFile("public/brand/docentetuc-logo.webp", await sharp(logoPng).webp({ quality: 92, effort: 6 }).toBuffer());
const logoDarkRaw = await sharp(logoPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const darkPixels = Buffer.from(logoDarkRaw.data);
const wordmarkStart = Math.round(278 * logoDarkRaw.info.width / 1200);
let minLuminance = 1, maxLuminance = 0;
for (let y = 0; y < logoDarkRaw.info.height; y += 1) {
  for (let x = wordmarkStart; x < logoDarkRaw.info.width; x += 1) {
    const i = (y * logoDarkRaw.info.width + x) * 4;
    if (logoDarkRaw.data[i + 3] === 0) continue;
    const l = (0.299 * logoDarkRaw.data[i] + 0.587 * logoDarkRaw.data[i + 1] + 0.114 * logoDarkRaw.data[i + 2]) / 255;
    if (l < minLuminance) minLuminance = l;
    if (l > maxLuminance) maxLuminance = l;
  }
}
const darkLavender = [192, 171, 255];
const paleLavender = [244, 236, 255];
for (let y = 0; y < logoDarkRaw.info.height; y += 1) {
  for (let x = wordmarkStart; x < logoDarkRaw.info.width; x += 1) {
    const i = (y * logoDarkRaw.info.width + x) * 4;
    if (logoDarkRaw.data[i + 3] === 0) continue;
    const l = (0.299 * logoDarkRaw.data[i] + 0.587 * logoDarkRaw.data[i + 1] + 0.114 * logoDarkRaw.data[i + 2]) / 255;
    const t = Math.max(0, Math.min(1, (l - minLuminance) / Math.max(0.0001, maxLuminance - minLuminance)));
    darkPixels[i] = Math.round(darkLavender[0] + (paleLavender[0] - darkLavender[0]) * t);
    darkPixels[i + 1] = Math.round(darkLavender[1] + (paleLavender[1] - darkLavender[1]) * t);
    darkPixels[i + 2] = Math.round(darkLavender[2] + (paleLavender[2] - darkLavender[2]) * t);
  }
}
await writeFile("public/brand/docentetuc-logo-dark.webp", await sharp(darkPixels, { raw: { width: logoDarkRaw.info.width, height: logoDarkRaw.info.height, channels: 4 } }).webp({ quality: 92, effort: 6 }).toBuffer());
await writeFile("public/brand/docentetuc-icono.webp", await sharp(icon).resize(512, 512).webp({ quality: 92, effort: 6 }).toBuffer());

// Browser, PWA, Apple and notification icons.
await writeFile("public/brand/docentetuc-favicon.png", await png(icon, 64));
await writeFile("public/brand/docentetuc-icon-192.png", await png(icon, 192));
await writeFile("public/brand/docentetuc-icon-512.png", await png(icon, 512));
await writeFile("public/brand/docentetuc-maskable-512.png", await png(icon, 512, LIGHT_BACKGROUND));
await writeFile("public/brand/docentetuc-apple-touch.png", await png(icon, 180, LIGHT_BACKGROUND));
await writeFile("public/brand/docentetuc-notification-badge.png", await png(icon, 96));

// Android launcher, adaptive foreground and splash use the same approved square icon.
await writeFile("android/app/src/main/res/mipmap/ic_launcher.png", await png(icon, 512, LIGHT_BACKGROUND));
await writeFile("android/app/src/main/res/drawable/app_icon.png", await png(icon, 512));
await writeFile("android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png",
  await compositeOnCanvas(icon, 512, 384, { r: 0, g: 0, b: 0, alpha: 0 }));

console.log(JSON.stringify({ iconSource: ICON_SOURCE, logoSource: LOGO_SOURCE, logoWidth, logoHeight }));
