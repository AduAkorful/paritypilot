export function backendOrigin(configured: string): string {
  const url = new URL(configured);
  const localhost = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || ![url.origin, `${url.origin}/`].includes(configured) ||
      (url.protocol !== "https:" && !localhost)) {
    throw new Error("Backend requests require an HTTPS origin or local HTTP loopback.");
  }
  return url.origin;
}
