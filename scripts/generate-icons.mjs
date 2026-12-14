import sharp from "../node_modules/.pnpm/sharp@0.34.5/node_modules/sharp/lib/index.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const markSvg = await readFile("public/brand/docentetuc-mark.svg", "utf8");
const maskableSvg = await readFile("public/brand/docentetuc-mark-maskable.svg", "utf8");
const foregroundSvg = markSvg
  .replace(/<defs>[\s\S]*?<\/defs>/u, "")
  .replace(/<rect[^>]*\/>/gu, "")
  .replace(/fill-opacity="\.14"/u, 'fill-opacity=".42"')
  .replace(/stroke-opacity="\.12"/u, 'stroke-opacity=".28"');
const badgeSvg = foregroundSvg
  .replace(/fill-opacity="\.42"/u, 'fill-opacity=".55"')
  .replace(/stroke-opacity="\.28"/u, 'stroke-opacity=".38"');
const recoverLavender = "#fbf7ff";

await mkdir("android/app/src/main/res/mipmap", { recursive: true });
await mkdir("android/app/src/main/res/mipmap-anydpi-v26", { recursive: true });
await mkdir("android/app/src/main/res/drawable-nodpi", { recursive: true });

const render = async (svg, size, background) => {
  let image = sharp(Buffer.from(svg)).resize(size, size);
  if (background) image = image.flatten({ background });
  return image.png().toBuffer();
};
const writePng = async (path, svg, size, background) => writeFile(path, await render(svg, size, background));

await writePng("public/icon-192.png", markSvg, 192);
await writePng("public/icon-512.png", markSvg, 512);
await writePng("public/brand/docentetuc-mark.png", markSvg, 512);
await writeFile("public/favicon.svg", markSvg);
await writePng("public/favicon.png", markSvg, 64);
await writePng("public/apple-touch-icon.png", maskableSvg, 180, recoverLavender);
await writePng("public/icon-maskable-512.png", maskableSvg, 512, recoverLavender);
await writePng("public/notification-badge.png", badgeSvg, 96);
await writePng("public/docentetuc-logo.png", markSvg, 512);
await writeFile("public/docentetuc-logo.webp", await sharp(Buffer.from(markSvg)).resize(512, 512).webp({ quality: 88, effort: 6 }).toBuffer());

await writePng("android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png", foregroundSvg, 512);
await writePng("android/app/src/main/res/drawable/app_icon.png", markSvg, 512);
await writePng("android/app/src/main/res/mipmap/ic_launcher.png", maskableSvg, 512, recoverLavender);
console.log("DocenteTuc icon set generated from public/brand/docentetuc-mark.svg");
