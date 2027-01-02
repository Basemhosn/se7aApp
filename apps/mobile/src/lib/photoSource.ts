/**
 * Image source for a photo in a private Storage bucket.
 *
 * The API signs a fresh URL on every response, so the same photo arrives
 * with a different `?token=` each time and expo-image downloads it again.
 * Keying the cache on the URL without its query makes the photo reusable.
 *
 * Only for objects that are never overwritten in place (plate and menu
 * scans, progress photos). Don't use it for the profile picture, which is
 * always stored at the same path.
 */
export function photoSource(uri: string): { uri: string; cacheKey?: string } {
  if (!uri.includes("/object/sign/")) return { uri };
  return { uri, cacheKey: uri.split("?")[0] };
}
