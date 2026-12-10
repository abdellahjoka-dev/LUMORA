const ORIGIN = "https://lumora-q55u.onrender.com";

function rewrite(value, origin) {
  if (typeof value === "string") return value.replaceAll(ORIGIN + "/api/posters/", origin + "/api/posters/");
  if (Array.isArray(value)) return value.map(v => rewrite(v, origin));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = rewrite(v, origin);
    return out;
  }
  return value;
}

export async function onRequest({ request }) {
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, ORIGIN);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  headers.delete("connection");

  let body;
  if (request.method !== "GET" && request.method !== "HEAD") {
    const raw = await request.arrayBuffer();
    const type = request.headers.get("content-type") || "";
    if (type.includes("application/json") && raw.byteLength) {
      try {
        const data = JSON.parse(new TextDecoder().decode(raw));
        if (data && typeof data.poster === "string") {
          data.poster = data.poster.replace(incoming.origin + "/api/posters/", ORIGIN + "/api/posters/");
        }
        body = JSON.stringify(data);
      } catch {
        body = raw;
      }
    } else {
      body = raw;
    }
  }

  const upstream = await fetch(target, {
    method: request.method,
    headers,
    body,
    redirect: "manual"
  });

  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.delete("content-length");
  responseHeaders.delete("transfer-encoding");
  const contentType = responseHeaders.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const raw = await upstream.text();
    try {
      const data = JSON.parse(raw);
      const rewritten = rewrite(data, incoming.origin);
      return new Response(JSON.stringify(rewritten), {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders
      });
    } catch {
      return new Response(raw, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders
      });
    }
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders
  });
}
