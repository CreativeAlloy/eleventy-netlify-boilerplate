// Tells IndexNow (Bing, DuckDuckGo's source index, Yandex, ...) which pages
// changed in this deploy. After each build it hashes every page listed in
// sitemap.xml and compares against the hashes cached from the previous build;
// once a production deploy is live, it submits only the new or changed URLs.
// A failed submission is logged, never fails the deploy, and is not retried.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const HOST = "thewaspalloy.org";
const KEY = "a6e01a8aa7c9e28f258a9c19688f5062";
const CACHE_FILE = ".indexnow-hashes.json";

let changed = [];
let hashes = null;

function pageFile(publishDir, url) {
  const p = decodeURIComponent(new URL(url).pathname);
  return path.join(publishDir, p.endsWith("/") ? p + "index.html" : p);
}

module.exports = {
  async onPostBuild({ constants, utils }) {
    const publishDir = constants.PUBLISH_DIR;
    const sitemap = path.join(publishDir, "sitemap.xml");
    if (!fs.existsSync(sitemap)) {
      console.log("IndexNow: no sitemap.xml, skipping");
      return;
    }

    const urls = [...fs.readFileSync(sitemap, "utf8").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

    let previous = {};
    if (await utils.cache.restore(CACHE_FILE)) {
      try { previous = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")); } catch {}
    }

    hashes = {};
    for (const url of urls) {
      const file = pageFile(publishDir, url);
      if (!fs.existsSync(file)) continue;
      hashes[url] = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      if (previous[url] !== hashes[url]) changed.push(url);
    }
    console.log(`IndexNow: ${changed.length} of ${urls.length} sitemap URLs are new or changed`);

    fs.writeFileSync(CACHE_FILE, JSON.stringify(hashes));
    await utils.cache.save(CACHE_FILE);
  },

  async onSuccess() {
    if (!hashes) return;
    if (process.env.CONTEXT !== "production") {
      console.log(`IndexNow: ${process.env.CONTEXT} deploy, not submitting`);
      return;
    }

    if (!changed.length) return;

    try {
      const res = await fetch("https://api.indexnow.org/indexnow", {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          host: HOST,
          key: KEY,
          keyLocation: `https://${HOST}/${KEY}.txt`,
          urlList: changed.slice(0, 10000),
        }),
      });
      const detail = res.ok ? "" : `: ${await res.text()}`;
      console.log(`IndexNow: submitted ${changed.length} URLs, HTTP ${res.status}${detail}`);
    } catch (e) {
      console.log(`IndexNow: submission failed: ${e.message}`);
    }
  },
};
