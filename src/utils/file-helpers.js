import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";

import { PipelineError } from "./errors.js";

function wrapFileError(message, originalError) {
  return new PipelineError(message, {
    agent: "file-helpers",
    brand: "shared",
    originalError
  });
}

function normalizeBase64(value) {
  return value.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
}

/**
 * Ensures a directory exists by creating it recursively when needed.
 */
export async function ensureDir(dirPath) {
  try {
    await mkdir(dirPath, { recursive: true });
    return dirPath;
  } catch (error) {
    throw wrapFileError(`Unable to create directory: ${dirPath}`, error);
  }
}

/**
 * Writes JSON to disk using stable, pretty-printed formatting.
 */
export async function writeJSON(filePath, data) {
  try {
    await ensureDir(path.dirname(filePath));
    await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    return filePath;
  } catch (error) {
    throw wrapFileError(`Unable to write JSON file: ${filePath}`, error);
  }
}

/**
 * Reads and parses JSON with descriptive error wrapping.
 */
export async function readJSON(filePath) {
  try {
    const contents = await readFile(filePath, "utf8");
    return JSON.parse(contents);
  } catch (error) {
    throw wrapFileError(`Unable to read JSON file: ${filePath}`, error);
  }
}

/**
 * Decodes a base64-encoded PNG payload and writes it to disk.
 */
export async function writeBase64Image(base64, filePath) {
  try {
    const buffer = Buffer.from(normalizeBase64(base64), "base64");
    await writeBuffer(buffer, filePath);
    return filePath;
  } catch (error) {
    throw wrapFileError(`Unable to write base64 image: ${filePath}`, error);
  }
}

/**
 * Writes a raw buffer to disk, creating parent directories first.
 */
export async function writeBuffer(buffer, filePath) {
  try {
    await ensureDir(path.dirname(filePath));
    await writeFile(filePath, buffer);
    return filePath;
  } catch (error) {
    throw wrapFileError(`Unable to write buffer file: ${filePath}`, error);
  }
}
