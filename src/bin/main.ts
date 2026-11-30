import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

const usage = "Usage: shuclips <server|worker|ctl> [arguments]";

export async function main(args = process.argv.slice(2)) {
  const [command, ...rest] = args;
  switch (command) {
    case "ctl":
      await (await import("./ctl")).main(rest);
      break;
    case "server": {
      if (rest.length) throw new Error(usage);
      const bundled = join(
        dirname(process.execPath),
        "src",
        "db",
        "migrations",
      );
      if (!process.env.SHUCLIPS_MIGRATIONS && existsSync(bundled)) {
        process.env.SHUCLIPS_MIGRATIONS = bundled;
      }
      await (await import("./server")).main();
      break;
    }
    case "worker":
      if (rest.length) throw new Error(usage);
      await (await import("./worker")).main();
      break;
    case undefined:
    case "-h":
    case "--help":
      console.log(usage);
      break;
    default:
      throw new Error(`Unknown command: ${command}. ${usage}`);
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(
      `shuclips: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
