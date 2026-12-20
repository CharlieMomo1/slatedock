import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { readFile } from "node:fs/promises";
import { load } from "cheerio";
import mime from "mime-types";
import type { FastifyInstance, FastifyReply } from "fastify";

export function mathAssets(app: FastifyInstance) {
  const dist = dirname(createRequire(import.meta.url).resolve("katex"));
  app.get<{ Params: { "*": string } }>("/api/math/*", async (req, reply) => {
    const file = req.params["*"];
    if (
      !/^(katex\.min\.(css|js)|contrib\/auto-render\.min\.js|fonts\/[\w-]+\.(woff2?|ttf))$/.test(
        file,
      )
    )
      return reply.code(404).send();
    return reply
      .header("Access-Control-Allow-Origin", "*")
      .type(mime.lookup(file) || "application/octet-stream")
      .send(await readFile(join(dist, file)));
  });
}
export function reading(reply: FastifyReply, data: Buffer) {
  const nonce = randomBytes(18).toString("base64");
  const $ = load(data.toString());
  $("script,base,iframe,object,embed,meta[http-equiv]").remove();
  $("head").append(
    '<link rel="stylesheet" href="/api/math/katex.min.css"><style>body{font:17px/1.7 system-ui;color:#20334b;margin:24px;overflow-wrap:anywhere}img{max-width:100%}pre{overflow:auto}@media(prefers-color-scheme:dark){html{color-scheme:dark;background:#152237}body{color:#edf3fd}a{color:#8ebdff}}</style>',
  );
  $("body")
    .append(`<script nonce="${nonce}" src="/api/math/katex.min.js"></script><script nonce="${nonce}" src="/api/math/contrib/auto-render.min.js"></script>
<script nonce="${nonce}">
new ResizeObserver(()=>parent.postMessage({readingHeight:document.body.offsetHeight+52},"*")).observe(document.body)
window.renderMathInElement?.(document.body,{throwOnError:false,delimiters:[{left:"$$",right:"$$",display:true},{left:"\\\\[",right:"\\\\]",display:true},{left:"\\\\(",right:"\\\\)",display:false},{left:"$",right:"$",display:false}]})
</script>`);
  return reply
    .header(
      "Content-Security-Policy",
      `sandbox allow-scripts; default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; base-uri 'none'`,
    )
    .type("text/html; charset=utf-8")
    .send("<!doctype html>" + $.html("html"));
}
