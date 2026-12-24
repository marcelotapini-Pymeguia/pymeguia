// Adapta los handlers al formato actual de Netlify Functions (Request/Response).
// Hace falta para que Netlify Blobs permita lecturas al día ("strong"), que usa el tope diario.
export function serve(handler, { binary = false } = {}) {
  return async (req) => {
    const raw = Buffer.from(await req.arrayBuffer());
    const result = await handler({
      httpMethod: req.method,
      headers: Object.fromEntries(req.headers),
      isBase64Encoded: binary,
      body: raw.toString(binary ? 'base64' : 'utf8')
    });
    return new Response(result.body, { status: result.statusCode, headers: result.headers });
  };
}
