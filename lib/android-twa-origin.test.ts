import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const origin = "https://docentetuc.com.ar";

test("Android TWA y asset statement usan el mismo dominio propio de producción", () => {
  const gradle = readFileSync(new URL("../android/app/build.gradle.kts", import.meta.url), "utf8");
  const strings = readFileSync(new URL("../android/app/src/main/res/values/strings.xml", import.meta.url), "utf8");
  const productionDefaults = gradle.split("defaultConfig {")[1]?.split("}")[0] || "";
  assert.match(productionDefaults, /applicationId = "ar\.com\.docentetuc\.app"/u);
  assert.match(productionDefaults, /versionCode = 13/u);
  assert.match(productionDefaults, /versionName = "1\.3\.0"/u);
  assert.match(productionDefaults, /manifestPlaceholders\["twaUrl"\] = "https:\/\/docentetuc\.com\.ar\/"/u);
  assert.match(productionDefaults, /manifestPlaceholders\["twaHost"\] = "docentetuc\.com\.ar"/u);
  assert.ok(strings.includes(`"site":"${origin}"`));
  assert.doesNotMatch(productionDefaults, /docentetuc\.possee41\.workers\.dev/u);
  assert.doesNotMatch(strings, /docentetuc\.possee41\.workers\.dev/u);
});
