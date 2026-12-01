import { readFileSync } from "node:fs";

export function browserGeometry() {
  const source = readFileSync(
    new URL("../render/format-geometry.ts", import.meta.url),
    "utf8",
  );
  return new Bun.Transpiler({ loader: "ts" }).transformSync(source);
}
