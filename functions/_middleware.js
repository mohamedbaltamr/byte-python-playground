export async function onRequest(context) {
  const response = await context.next();

  const updated = new Response(response.body, response);

  updated.headers.set(
    "Cross-Origin-Opener-Policy",
    "same-origin"
  );

  updated.headers.set(
    "Cross-Origin-Embedder-Policy",
    "require-corp"
  );

  updated.headers.set(
    "Permissions-Policy",
    "cross-origin-isolated=(self)"
  );

  return updated;
}
