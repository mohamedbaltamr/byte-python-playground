export async function onRequest(context) {
  const response = await context.next();
  const headers = new Headers(response.headers);

  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Permissions-Policy", "cross-origin-isolated=(self)");
  headers.set("X-BYTE-Middleware", "active");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}
