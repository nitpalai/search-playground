/** Parsed CLI arguments. */
export interface ParsedArgs {
  positional: string[];
  flags: Map<string, string>;
}

/** Parse process.argv-style argument array into positional and flag maps. */
export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string>();

  for (let i = 0; i < argv.length; i++) {
    if (argv[i]!.startsWith("--")) {
      flags.set(argv[i]!, argv[i + 1] ?? "");
      i++;
    } else {
      positional.push(argv[i]!);
    }
  }

  return { positional, flags };
}

/** Look up a flag value with a fallback default. */
export function getFlag(
  flags: Map<string, string>,
  flag: string,
  defaultVal: string,
): string {
  return flags.get(flag) ?? defaultVal;
}
