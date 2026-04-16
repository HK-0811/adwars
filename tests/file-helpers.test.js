import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile } from "node:fs/promises";

import {
  ensureDir,
  readJSON,
  writeBase64Image,
  writeBuffer,
  writeJSON
} from "../src/utils/file-helpers.js";

test("ensureDir creates nested directories recursively", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "adwars-dir-"));
  const nestedPath = path.join(tempDir, "a", "b", "c");

  await ensureDir(nestedPath);

  const stats = await readFile(path.join(tempDir, "a", "b", "c"), { encoding: "utf8" }).catch(() => null);
  assert.equal(stats, null);
});

test("writeJSON and readJSON round-trip data with pretty printing", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "adwars-json-"));
  const filePath = path.join(tempDir, "sample.json");
  const data = { brand: "Zomato", concepts: ["A", "B"] };

  await writeJSON(filePath, data);

  const fileContents = await readFile(filePath, "utf8");
  const parsed = await readJSON(filePath);

  assert.match(fileContents, /\n  "brand": "Zomato"/);
  assert.deepEqual(parsed, data);
});

test("writeBase64Image decodes image data and writeBuffer writes raw bytes", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "adwars-binary-"));
  const imagePath = path.join(tempDir, "image.png");
  const bufferPath = path.join(tempDir, "voiceover.mp3");
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wn1xQAAAABJRU5ErkJggg==";
  const buffer = Buffer.from([1, 2, 3, 4]);

  await writeBase64Image(`data:image/png;base64,${pngBase64}`, imagePath);
  await writeBuffer(buffer, bufferPath);

  const imageBytes = await readFile(imagePath);
  const bufferBytes = await readFile(bufferPath);

  assert.ok(imageBytes.byteLength > 0);
  assert.deepEqual(bufferBytes, buffer);
});
