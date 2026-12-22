// Only the companion documents participate. The install query has no effect
// on product documents, API paths, unknown URLs, or files served directly.
const pages = new Set(["/", "/support", "/privacy", "/known-issues", "/changelog"]);

export function installationReturn(location: URL): string | null {
  const { pathname, search, hash } = location;
  const query = new URLSearchParams(search);
  if (!pages.has(pathname) || query.get("platform")?.toLowerCase() !== "ios") return null;
  switch (query.get("install")) {
    case "1":
    case "true":
      query.delete("install");
      query.delete("platform");
      return pathname + (query.size ? "?" + query.toString() : "") + hash;
    default:
      return null;
  }
}
