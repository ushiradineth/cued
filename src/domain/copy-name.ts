export function copyName(
  name: string,
  exists: (name: string) => boolean,
): string {
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? " copy" : ` copy ${number}`;
    const base = name
      .slice(0, 64 - suffix.length)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
    const candidate = base + suffix;
    if (!exists(candidate)) return candidate;
  }
}
