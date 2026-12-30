const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

function stripQueryString(urlPath: string): string {
  return urlPath.split("?", 1)[0];
}

/** A build's hashed files: bundles under /assets/, images under /_assets/. */
export function isHashedAssetPath(urlPath: string): boolean {
  const normalizedPath = stripQueryString(urlPath);
  return (
    normalizedPath.startsWith("/assets/") ||
    normalizedPath.startsWith("/_assets/")
  );
}

export function getStaticAssetCacheControl(
  urlPath: string | undefined,
): string | undefined {
  if (!urlPath) {
    return undefined;
  }

  if (isHashedAssetPath(urlPath)) {
    return IMMUTABLE_CACHE_CONTROL;
  }

  return undefined;
}

export function applyStaticAssetCacheControl(
  setHeader: (name: string, value: string) => void,
  urlPath: string | undefined,
): void {
  const cacheControl = getStaticAssetCacheControl(urlPath);
  if (cacheControl) {
    setHeader("Cache-Control", cacheControl);
  }
}
