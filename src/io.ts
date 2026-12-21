import { promises as fs } from "node:fs";
import path from "node:path";
import { InputError } from "./errors.js";
import { MAX_JSON_BYTES } from "./validation.js";

export async function readUtf8File(
  filePath: string,
  label: string,
  maxBytes = MAX_JSON_BYTES,
): Promise<string> {
  const resolved = path.resolve(filePath);
  let stats;
  try {
    stats = await fs.stat(resolved);
  } catch (error) {
    throw new InputError(
      "file_not_found",
      `Cannot read ${label} file ${resolved}: ${(error as Error).message}`,
    );
  }
  if (!stats.isFile()) {
    throw new InputError("not_a_file", `${label} path ${resolved} is not a regular file.`);
  }
  if (stats.size > maxBytes) {
    throw new InputError(
      "file_too_large",
      `${label} file ${resolved} is larger than ${maxBytes} bytes.`,
    );
  }

  let bytes: Buffer;
  try {
    bytes = await fs.readFile(resolved);
  } catch (error) {
    throw new InputError(
      "file_not_found",
      `Cannot read ${label} file ${resolved}: ${(error as Error).message}`,
    );
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new InputError("invalid_utf8", `${label} file ${resolved} is not valid UTF-8.`);
  }
}

export async function readJsonFile(
  filePath: string,
  label: string,
  maxBytes = MAX_JSON_BYTES,
): Promise<unknown> {
  const text = await readUtf8File(filePath, label, maxBytes);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new InputError("invalid_json", `${label} file ${path.resolve(filePath)} does not contain valid JSON.`);
  }
}
