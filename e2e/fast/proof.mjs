// A small real proof document (a 1x1 PNG) for the forms that require one.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAST_DIR } from "./lib.mjs";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

export function proofFile() {
  const file = join(FAST_DIR, "medical-certificate.png");
  if (!existsSync(file)) { mkdirSync(FAST_DIR, { recursive: true }); writeFileSync(file, Buffer.from(PNG, "base64")); }
  return file;
}
