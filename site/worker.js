const ORIGIN_HOSTS = new Set(["wolfpck.dev"]);
const RELEASE_FILE = /^\/releases\/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\/([A-Za-z0-9._-]+)$/;

function github(env, path) {
  return `https://github.com/${env.RELEASE_REPO}/releases/${path}`;
}

async function latest(env) {
  const response = await fetch(github(env, "latest/download/latest.json"), { cf: { cacheTtl: 60, cacheEverything: true } });
  return response.ok ? response.json() : null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const read = request.method === "GET" || request.method === "HEAD";
    if (read && url.pathname === "/install") {
      const script = await env.ASSETS.fetch(new URL("/install.sh", url));
      return new Response(request.method === "HEAD" ? null : script.body, {
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" },
      });
    }
    if (read && url.pathname === "/releases/latest.json") {
      const manifest = await latest(env);
      if (!manifest) return new Response("No release yet", { status: 404 });
      return Response.json(manifest, { headers: { "cache-control": "public, max-age=60", "access-control-allow-origin": "*" } });
    }
    if (read && url.pathname === "/download/mac") {
      const manifest = await latest(env);
      if (!manifest) return new Response("No release yet", { status: 404 });
      return Response.redirect(github(env, `download/v${manifest.version}/${manifest.files.dmg.name}`), 302);
    }
    const file = read && url.pathname.match(RELEASE_FILE);
    if (file) return Response.redirect(github(env, `download/v${file[1]}/${file[2]}`), 302);
    if (ORIGIN_HOSTS.has(url.hostname)) return fetch(request);
    return new Response("Not found", { status: 404 });
  },
};
