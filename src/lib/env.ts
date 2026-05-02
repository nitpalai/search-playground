import * as fs from "fs";

/**
 * Reads a .env file and returns key/value pairs.
 * Strips surrounding quotes from values.
 * Exits the process if the file does not exist.
 */
export function loadEnv(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) {
    console.error(`\x1b[31m✗ .env not found at ${filePath}\x1b[0m`);
    process.exit(1);
  }

  const env: Record<string, string> = {};

  for (const line of fs.readFileSync(filePath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed
      .slice(eqIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    env[key] = val;
  }

  return env;
}
