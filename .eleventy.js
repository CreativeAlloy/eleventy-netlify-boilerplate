const { DateTime } = require("luxon");
const CleanCSS = require("clean-css");
const UglifyJS = require("uglify-js");
const htmlmin = require("html-minifier");
const eleventyNavigationPlugin = require("@11ty/eleventy-navigation");
const rssPlugin = require("@11ty/eleventy-plugin-rss");
const sitemapPlugin = require("@quasibit/eleventy-plugin-sitemap");
const pluginTOC = require('eleventy-plugin-toc');
const fs = require("fs");

// Safely load a JSON data file (missing or invalid file => {}), cached per build.
const jsonCache = new Map();
function loadJson(file) {
  if (jsonCache.has(file)) return jsonCache.get(file);
  let data = {};
  try {
    if (fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    console.warn(`Could not parse ${file}: ${e.message}`);
  }
  jsonCache.set(file, data);
  return data;
}

// Escape a string for literal use inside a RegExp
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Turn _data/lexicon.json into a flat list of { term, title, definition }, one per spelling.
// Format: [{ "terms": ["Large Language Model(s)", "LLM(s)"], "description": "..." }, ...]
//   - "(s)" means "match both with and without the s": "LLM(s)" matches LLM and LLMs.
//   - The first term (without "(s)") is the popup title for every spelling of the entry.
// The old { "Term": "description" } format is still accepted.
function expandLexicon(data) {
  const entries = Array.isArray(data)
    ? data
    : Object.entries(data || {}).map(([term, description]) => ({ terms: [term], description }));

  const variants = [];
  for (const entry of entries) {
    const terms = Array.isArray(entry.terms) ? entry.terms : [entry.terms];
    if (!terms.length || !terms[0] || !entry.description) continue;
    const title = terms[0].replace(/\(s\)/g, "");
    for (const term of terms) {
      const spellings = term.includes("(s)")
        ? [term.replace(/\(s\)/g, ""), term.replace(/\(s\)/g, "s")]
        : [term];
      for (const spelling of spellings) variants.push({ term: spelling, title, definition: entry.description });
    }
  }
  return variants;
}

// Build the RegExp source for one lexicon spelling, as it appears in rendered HTML:
// "&" is written "&amp;" there, and a space or a hyphen matches either one.
function lexiconPattern(term) {
  return term
    .replace(/&amp;/g, "&")
    .split(/[ -]/)
    .map(part => escapeRe(part).replace(/&/g, "&amp;"))
    .join("[ -]");
}

module.exports = function (eleventyConfig) {

  // Reset cached JSON data at the start of every (re)build
  eleventyConfig.on("eleventy.before", () => jsonCache.clear());

  // Register Plugins
  // Eleventy Navigation https://www.11ty.dev/docs/plugins/navigation/
  eleventyConfig.addPlugin(pluginTOC, {
    tags: ['h2', 'h3', 'h4'],
    wrapper: 'nav',
    wrapperClass: 'toc-nav',
    ul: true,
    flat: false
  });

  eleventyConfig.addPlugin(eleventyNavigationPlugin);
  eleventyConfig.addPlugin(rssPlugin);
  eleventyConfig.addPlugin(sitemapPlugin, {
    sitemap: {
      hostname: "https://thewaspalloy.org",
    },
  });

  // This is required for the JSON-LD schema in head.njk
  // Date formatting (ISO 8601 / RFC3339) for Schema and RSS
  eleventyConfig.addFilter("dateToRfc3339", (dateObj) => {
    if (!dateObj) return "";
    try {
      const date = (dateObj instanceof Date) ? dateObj : new Date(dateObj);
      if (isNaN(date.getTime())) return "";
      return DateTime.fromJSDate(date, { zone: "utc" }).toISO();
    } catch (e) {
      return "";
    }
  });

  // Ensure robots.txt is copied to the live site
  eleventyConfig.addPassthroughCopy("robots.txt");
  // IndexNow key file, which proves to search engines that our submissions are ours
  eleventyConfig.addPassthroughCopy("a6e01a8aa7c9e28f258a9c19688f5062.txt");

  // Configuration API: use eleventyConfig.addLayoutAlias(from, to) to add
  // layout aliases! Say you have a bunch of existing content using
  // layout: post. If you don’t want to rewrite all of those values, just map
  // post to a new file like this:
  // eleventyConfig.addLayoutAlias("post", "layouts/my_new_post_layout.njk");

  // Merge data instead of overriding
  // https://www.11ty.dev/docs/data-deep-merge/
  eleventyConfig.setDataDeepMerge(true);

  // Add support for maintenance-free post authors
  // Adds an authors collection using the author key in our post frontmatter
  // Thanks to @pdehaan: https://github.com/pdehaan
  eleventyConfig.addCollection("authors", collection => {
    const blogs = collection.getFilteredByGlob("posts/*.md");
    return blogs.reduce((coll, post) => {
      const author = post.data.author;
      if (!author) {
        return coll;
      }
      if (!coll.hasOwnProperty(author)) {
        coll[author] = [];
      }
      coll[author].push(post.data);
      return coll;
    }, {});
  });

  // --- Sections: News and Archives ---
  // A section is defined by the folder an entry lives in, never by its tags:
  //   posts/*.md    -> News     (/posts/<slug>/,    tags listed under /tags/<tag>/)
  //   archives/*.md -> Archives (/archives/<slug>/, tags listed under /archives/tags/<tag>/)
  // Each section has its own collection and its own tag pages, so neither one has to
  // filter the other out, and a tag link always leads to the section it came from.
  const NEWS_GLOB = "posts/*.md";
  const ARCHIVE_GLOB = "archives/*.md";
  // Folder tags added by posts.json / archives.json: not shown on cards, no tag page.
  const SECTION_TAGS = ["post", "archive"];

  const groupByTag = items => {
    const map = {};
    for (const item of items) {
      for (const tag of item.data.tags || []) {
        if (SECTION_TAGS.includes(tag)) continue;
        (map[tag] = map[tag] || []).push(item);
      }
    }
    return map;
  };

  eleventyConfig.addCollection("news", c => c.getFilteredByGlob(NEWS_GLOB));
  eleventyConfig.addCollection("archiveEntries", c => c.getFilteredByGlob(ARCHIVE_GLOB));
  eleventyConfig.addCollection("newsTags", c => groupByTag(c.getFilteredByGlob(NEWS_GLOB)));
  eleventyConfig.addCollection("archiveTags", c => groupByTag(c.getFilteredByGlob(ARCHIVE_GLOB)));

  // --- Bookshelf ---
  // Books live in bookshelf/<book>/, one Markdown file per chapter. Front matter gives
  // `part` and `chapter` (chapter 0 = the part's unnumbered opener); book-level data
  // (title, author, covers, part names) lives in _data/books.json under the same <book> key.
  // Every "## " heading in a chapter becomes a numbered section: §part.chapter.section.
  const BOOK_GLOB = "bookshelf/*/*.md";
  const byReadingOrder = (a, b) =>
    String(a.data.book).localeCompare(String(b.data.book)) ||
    (a.data.part - b.data.part) ||
    (a.data.chapter - b.data.chapter);

  eleventyConfig.addCollection("bookChapters", c => c.getFilteredByGlob(BOOK_GLOB).sort(byReadingOrder));

  // Chapters of one book, in reading order
  eleventyConfig.addFilter("chaptersOf", (chapters, book) =>
    (chapters || []).filter(ch => ch.data.book === book)
  );

  // Previous/next chapter around the one at `url` (in a chaptersOf list)
  eleventyConfig.addFilter("chapterNeighbors", (chapters, url) => {
    const list = chapters || [];
    const i = list.findIndex(ch => ch.url === url);
    return {
      prev: i > 0 ? list[i - 1] : null,
      next: i >= 0 && i < list.length - 1 ? list[i + 1] : null,
      first: list[0] || null
    };
  });

  // Section anchors: §1.4.2 -> id "s1-4-2". Single-part books drop the part from the label
  // (§4.2) but keep it in the id, so anchors look the same in every book.
  const sectionId = (part, chapter, n) => `s${part}-${chapter}${n ? `-${n}` : ""}`;
  const sectionLabel = (part, chapter, n, singlePart) =>
    `§${singlePart ? "" : `${part}.`}${chapter}${n ? `.${n}` : ""}`;
  eleventyConfig.addFilter("sectionId", sectionId);
  eleventyConfig.addFilter("sectionLabel", sectionLabel);

  // Headings ("## ...") of a chapter, read from its Markdown source, for tables of contents.
  // Reading the file avoids depending on other pages' rendered content (render order).
  const stripInlineMd = s => s.replace(/[*_`]/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim();
  eleventyConfig.addFilter("bookHeadings", inputPath => {
    try {
      const src = fs.readFileSync(inputPath, "utf8").replace(/^---[\s\S]*?\n---/, "");
      return [...src.matchAll(/^##\s+(.+?)\s*#*\s*$/gm)].map(m => stripInlineMd(m[1]));
    } catch (e) {
      return [];
    }
  });

  // Number a rendered chapter's <h2> sections and give them stable ids (s<part>-<chapter>-<n>)
  eleventyConfig.addFilter("bookSections", (html, part, chapter, singlePart) => {
    let n = 0;
    return String(html || "").replace(/<h2\b([^>]*)>([\s\S]*?)<\/h2>/g, (m, attrs, inner) => {
      n++;
      const rest = attrs.replace(/\s*id="[^"]*"/, "");
      return `<h2 id="${sectionId(part, chapter, n)}" class="book-section"${rest}>` +
        `<span class="book-section-num">${sectionLabel(part, chapter, n, singlePart)}</span> ${inner}</h2>`;
    });
  });

  // Numbered sections of a book (its chapters minus the unnumbered openers), for the shelf
  eleventyConfig.addFilter("sectionCount", chapters =>
    (chapters || []).filter(ch => ch.data.chapter > 0).length
  );

  // Roman numerals for part numbers (Part I, II, III, ...)
  eleventyConfig.addFilter("roman", num => {
    let n = parseInt(num, 10);
    if (!(n > 0)) return String(num);
    const table = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
      [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
    let out = "";
    for (const [v, s] of table) while (n >= v) { out += s; n -= v; }
    return out;
  });

  // --- Custom Table Component ({% twatable %}) ---
  let twatableCounter = 0;
  eleventyConfig.addPairedShortcode("twatable", function (csvContent) {
    if (!csvContent || !csvContent.trim()) return "";

    // Robust RFC-4180 CSV Parser
    function parseCSV(text) {
      const lines = [];
      let row = [];
      let inQuotes = false;
      let curVal = "";
      const str = text.trim();

      for (let i = 0; i < str.length; i++) {
        const char = str[i];
        const nextChar = str[i + 1];

        if (char === '"') {
          if (inQuotes && nextChar === '"') {
            curVal += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (char === ',' && !inQuotes) {
          row.push(curVal.trim());
          curVal = "";
        } else if ((char === '\r' || char === '\n') && !inQuotes) {
          if (char === '\r' && nextChar === '\n') {
            i++;
          }
          row.push(curVal.trim());
          if (row.some(cell => cell.length > 0)) {
            lines.push(row);
          }
          row = [];
          curVal = "";
        } else {
          curVal += char;
        }
      }
      if (curVal.length > 0 || row.length > 0) {
        row.push(curVal.trim());
        if (row.some(cell => cell.length > 0)) {
          lines.push(row);
        }
      }
      return lines;
    }

    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      }[ch]));
    }

    const parsed = parseCSV(csvContent);
    if (parsed.length === 0) return "";

    const headers = parsed[0];
    const dataRows = parsed.slice(1);
    const tableId = `twatable-${++twatableCounter}`;

    const headersHtml = headers.map((h, idx) =>
      `<th scope="col" data-col="${idx}" tabindex="0" role="button" aria-label="Sort by ${esc(h)}"><span class="twatable-header-label">${esc(h)}</span><span class="twatable-sort-icon" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path class="sort-up" d="M7 10l5-5 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path class="sort-down" d="M7 14l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span></th>`
    ).join("");

    const rowsHtml = dataRows.map(row =>
      `<tr>${row.map(cell => `<td>${esc(cell)}</td>`).join("")}</tr>`
    ).join("");

    const colOptions = headers.map((h, idx) => `<option value="${idx}">${esc(h)}</option>`).join("");

    return `
      <div class="twatable-wrapper" id="${tableId}">
        <div class="twatable-toolbar">
          <div class="twatable-search-box">
            <input type="text" class="twatable-search" placeholder="Search table..." aria-label="Search table">
          </div>
          <div class="twatable-filter-box">
            <select class="twatable-filter-col" aria-label="Filter by column">
              <option value="">All Columns</option>
              ${colOptions}
            </select>
            <select class="twatable-filter-val" aria-label="Filter by value" disabled>
              <option value="">All Values</option>
            </select>
            <button type="button" class="twatable-reset-btn" title="Reset table search and filters">Reset</button>
          </div>
        </div><div class="twatable-table-scroll"><table class="twatable"><thead><tr>${headersHtml}</tr></thead><tbody>${rowsHtml}</tbody></table></div><div class="twatable-footer">
          <div class="twatable-info"></div>
          <div class="twatable-pagination">
            <button type="button" class="twatable-page-btn twatable-prev" aria-label="Previous page"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 18l-6-6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
            <span class="twatable-page-display">1–30</span>
            <button type="button" class="twatable-page-btn twatable-next" aria-label="Next page"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 18l6-6-6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
            <div class="twatable-goto">
              <label class="twatable-goto-label" for="${tableId}-page">Page</label>
              <input type="number" id="${tableId}-page" class="twatable-page-input" min="1" step="1" value="1" inputmode="numeric" enterkeyhint="go">
              <span class="twatable-page-total">of 1</span>
              <button type="button" class="twatable-page-btn twatable-go-btn" aria-label="Go to entered page">Go</button>
            </div>
          </div>
        </div>
      </div>
    `.trim();
  });

  // Tags for list cards: hide the section tags ("post", "archive") and cap how many are shown
  eleventyConfig.addFilter("cardTags", (tags, max = 6) => {
    const visible = (tags || []).filter(t => !SECTION_TAGS.includes(t));
    return { shown: visible.slice(0, max), hidden: Math.max(0, visible.length - max) };
  });

  // Tag page URL for the section a post belongs to: pass the post's `archive` flag
  eleventyConfig.addFilter("tagUrl", (tag, isArchive) =>
    isArchive ? `/archives/tags/${tag}/` : `/tags/${tag}/`
  );

  // Date formatting (human readable)
  eleventyConfig.addFilter("readableDate", dateObj => {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    return DateTime.fromJSDate(d, { zone: "utc" }).toFormat("dd LLL yyyy");
  });

  // Date formatting (machine readable)
  eleventyConfig.addFilter("machineDate", dateObj => {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    return DateTime.fromJSDate(d, { zone: "utc" }).toFormat("yyyy-MM-dd");
  });

  // Minify CSS
  eleventyConfig.addFilter("cssmin", function (code) {
    return new CleanCSS({}).minify(code).styles;
  });

  // Minify JS
  eleventyConfig.addFilter("jsmin", function (code) {
    let minified = UglifyJS.minify(code);
    if (minified.error) {
      console.log("UglifyJS error: ", minified.error);
      return code;
    }
    return minified.code;
  });

  // Minify HTML output
  eleventyConfig.addTransform("htmlmin", function (content, outputPath) {
    if (outputPath.indexOf(".html") > -1) {
      let minified = htmlmin.minify(content, {
        useShortDoctype: true,
        removeComments: true,
        collapseWhitespace: true
      });
      return minified;
    }
    return content;
  });

  // Don't process folders with static assets e.g. images
  // --- Targeted Automatic Lexicon Scanner Transform ---
  eleventyConfig.addTransform("autoLexicon", function (content, outputPath) {
    // Posts (post-main-content) and book chapters (book-content) get lexicon tooltips
    if (outputPath && outputPath.endsWith(".html") && /<article class="(?:post-main-content|book-content)"/.test(content)) {

      const lexicon = expandLexicon(loadJson("./_data/lexicon.json"));

      return content.replace(/(<article class="(?:post-main-content|book-content)">)([\s\S]*?)(<\/article>)/, (match, openTag, body, closeTag) => {
        let updatedBody = body;

        // 1. Sort spellings by length descending so longest compound phrases match first
        const sortedEntries = [...lexicon].sort((a, b) => b.term.length - a.term.length);

        for (const { term, title, definition } of sortedEntries) {
          const safeDef = definition.replace(/"/g, '&quot;');
          const safeTitle = title.replace(/"/g, '&quot;');

          // 2. Protect existing <a>, <h1-6>, <pre>, <code>, and ALREADY WRAPPED .lexicon-term spans
          const regex = new RegExp(`(<a\\b[^>]*>[\\s\\S]*?<\\/a>|<span\\b[^>]*class="[^"]*lexicon-term[^"]*"[^>]*>[\\s\\S]*?<\\/span>|<h[1-6]\\b[^>]*>[\\s\\S]*?<\\/h[1-6]>|<pre\\b[^>]*>[\\s\\S]*?<\\/pre>|<code\\b[^>]*>[\\s\\S]*?<\\/code>|<script\\b[^>]*>[\\s\\S]*?<\\/script>|<style\\b[^>]*>[\\s\\S]*?<\\/style>|<textarea\\b[^>]*>[\\s\\S]*?<\\/textarea>|<[^>]+>)|\\b(${lexiconPattern(term)})\\b`, "gi");

          updatedBody = updatedBody.replace(regex, (m, tag, word) => {
            // If it matched any protected tag or an already-wrapped span, leave it untouched
            if (tag) return tag;
            return `<span class="lexicon-term" data-term="${safeTitle}" data-definition="${safeDef}" tabindex="0">${word}</span>`;
          });
        }

        return openTag + updatedBody + closeTag;
      });
    }
    return content;
  });

// --- Years Since: {% yearsSince 2019 %} -> whole years since 2019, counted at build time ---
  // Give a final year to stop the count there: {% yearsSince 2019 2031 %} stays at 12 from 2031 on.
  // Static pages are built on deploy, so the number changes with the first build of each new year.
  eleventyConfig.addShortcode("yearsSince", function(start, until) {
    const now = new Date().getFullYear();
    const end = until ? Math.min(now, Number(until)) : now;
    return String(Math.max(0, end - Number(start)));
  });

  // --- Reusable Citation Shortcode (With Blockquote Support) ---
  // citations.json is written in Markdown and shared with Alloy, who posts it to Discord as it is,
  // so the title, quote and source texts are rendered to HTML here. Links open in a new tab.
  const citationMd = require("markdown-it")({ html: true, breaks: true });
  const inNewTab = html => html.replace(/<a href=/g, '<a target="_blank" rel="noopener noreferrer" href=');

  eleventyConfig.addShortcode("citation", function(key, number, customAnchor) {
    const citations = loadJson("./_data/citations.json");

    const item = citations[key];
    const anchorId = customAnchor || `cite-${number}`;

    if (!item) {
      return `<p><strong>[${number}]</strong> <span id="${anchorId}"></span> [Citation "${key}" not found in _data/citations.json]</p>`;
    }

    const title = inNewTab(citationMd.renderInline(item.title));

    // Render blockquote if present
    const quoteHtml = item.quote ? `<blockquote>${inNewTab(citationMd.render(item.quote))}</blockquote>` : "";

    // Render bullet list only if sources exist
    const sourcesHtml = (item.sources && item.sources.length > 0)
      ? `<ul>\n${item.sources.map(s => s.url ? `<li><a href="${s.url}" target="_blank" rel="noopener noreferrer">${citationMd.renderInline(s.text)}</a></li>` : `<li>${inNewTab(citationMd.renderInline(s.text))}</li>`).join("\n")}\n</ul>`
      : "";

    return `<p><strong>[${number}]</strong> <span id="${anchorId}"></span> ${title}</p>\n${quoteHtml}\n${sourcesHtml}`;
  });

  eleventyConfig.addPassthroughCopy("_includes/assets/fonts"); // This ensures that custom fonts are built into the static website
  eleventyConfig.addPassthroughCopy("favicon.ico");
  eleventyConfig.addPassthroughCopy("static/img");
  eleventyConfig.addPassthroughCopy("static/audio");
  eleventyConfig.addPassthroughCopy("static/vid");
  eleventyConfig.addPassthroughCopy("admin/");
  eleventyConfig.addPassthroughCopy("_headers"); // Important _headers addition
  // We additionally output a copy of our CSS for use in Decap CMS previews
  eleventyConfig.addPassthroughCopy("_includes/assets/css/inline.css");

  eleventyConfig.addShortcode("get_first_image", function(content) {
    if (!content) return "";
    
    // Find all <img> tags in the content
    const matches = content.matchAll(/<img[^>]+src=["']([^"']+)["']/g);
    
    for (const match of matches) {
      const src = match[1];
      
      // EXCEPTION: Ignore avatars, comment templates, or template literal placeholders
      if (
        src.includes("avatars.githubusercontent.com") || 
        src.includes("${") || 
        src.includes("avatar") ||
        src.includes("comment")
      ) {
        continue; // Skip and check the next image
      }
      
      return src; // Return the first actual article image!
    }
    
    return ""; // No legitimate article image found -> trigger fallback!
  });

  /* Markdown Plugins */
  let markdownIt = require("markdown-it");
  let markdownItAnchor = require("markdown-it-anchor");
  let options = {
    html: true,
    breaks: true,
    linkify: true
  };
  let opts = {
    permalink: false
  };

  let md = markdownIt(options).use(markdownItAnchor, opts);

  // --- NEW: Custom Inline Markdown Syntax parser for &term&(definition) ---
  md.inline.ruler.after('text', 'lexicon_term', (state, silent) => {
    const start = state.pos;
    // Check if the current character is an ampersand '&'
    if (state.src.charCodeAt(start) !== 0x26) return false;

    // Look for the exact pattern &term&(definition)
    const match = state.src.slice(start).match(/^&([^&]+)&\(([^)]+)\)/);
    if (!match) return false;

    if (!silent) {
      const tokenOpen = state.push('html_inline', '', 0);
      const safeTerm = md.utils.escapeHtml(match[1]);
      const safeDef = md.utils.escapeHtml(match[2]);
      tokenOpen.content = `<span class="lexicon-term" data-definition="${safeDef}" tabindex="0">${safeTerm}</span>`;
    }

    state.pos += match[0].length;
    return true;
  });

// --- Custom Inline Markdown Syntax parser for !audio[Caption](url) ---
  md.inline.ruler.after('text', 'custom_audio', (state, silent) => {
    const start = state.pos;
    
    if (state.src.charCodeAt(start) !== 0x21) return false;

    const match = state.src.slice(start).match(/^!audio(?:\[([^\]]*)\])?\(([^)]+)\)/);
    if (!match) return false;

    if (!silent) {
      const caption = match[1] ? md.utils.escapeHtml(match[1]) : '';
      const src = md.utils.escapeHtml(match[2]);

      const token = state.push('html_inline', '', 0);
      token.content = `
        <div class="custom-audio-wrapper">
          <div class="custom-audio-player">
            ${caption ? `<p class="audio-caption">🎵 ${caption}</p>` : ''}
            <audio preload="metadata">
              <source src="${src}" type="audio/mpeg">
              Your browser does not support the audio element.
            </audio>
            <div class="audio-controls-row">
              <button type="button" class="audio-btn audio-play-btn" aria-label="Play">
                <svg class="play-icon" viewBox="0 0 24 24" width="18" height="18"><path d="M8 5v14l11-7z"/></svg>
                <svg class="pause-icon" viewBox="0 0 24 24" width="18" height="18" style="display:none;"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>
              </button>
              <div class="audio-progress-wrap">
                <input type="range" class="audio-seek-bar" min="0" max="100" value="0" step="0.1" aria-label="Seek time">
              </div>
              <div class="audio-time">
                <span class="time-current">0:00</span> / <span class="time-duration">0:00</span>
              </div>
              <button type="button" class="audio-btn audio-mute-btn" aria-label="Mute">
                <svg class="vol-icon" viewBox="0 0 24 24" width="18" height="18"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>
                <svg class="mute-icon" viewBox="0 0 24 24" width="18" height="18" style="display:none;"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/></svg>
              </button>
            </div>
          </div>
        </div>`;
    }

    state.pos += match[0].length;
    return true;
  });

  // --- Custom Inline Markdown Syntax parser for !video[Caption](url) ---
  md.inline.ruler.after('text', 'custom_video', (state, silent) => {
    const start = state.pos;
    
    if (state.src.charCodeAt(start) !== 0x21) return false;

    // Matches !video[Caption](url) or !video(url)
    const match = state.src.slice(start).match(/^!video(?:\[([^\]]*)\])?\(([^)]+)\)/);
    if (!match) return false;

    if (!silent) {
      const caption = match[1] ? md.utils.escapeHtml(match[1]) : '';
      const src = md.utils.escapeHtml(match[2]);

      const token = state.push('html_inline', '', 0);
      token.content = `
        <div class="custom-video-wrapper">
          <div class="custom-video-player">
            ${caption ? `<p class="video-caption">🎬 ${caption}</p>` : ''}
            <div class="video-screen-container">
              <video preload="metadata" playsinline>
                <source src="${src}" type="video/mp4">
                Your browser does not support the video element.
              </video>
            </div>
            <div class="video-controls-row">
              <button type="button" class="video-btn video-play-btn" aria-label="Play">
                <svg class="play-icon" viewBox="0 0 24 24" width="18" height="18"><path d="M8 5v14l11-7z"/></svg>
                <svg class="pause-icon" viewBox="0 0 24 24" width="18" height="18" style="display:none;"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>
              </button>
              <div class="video-progress-wrap">
                <input type="range" class="video-seek-bar" min="0" max="100" value="0" step="0.1" aria-label="Seek time">
              </div>
              <div class="video-time">
                <span class="time-current">0:00</span> / <span class="time-duration">0:00</span>
              </div>
              <button type="button" class="video-btn video-mute-btn" aria-label="Mute">
                <svg class="vol-icon" viewBox="0 0 24 24" width="18" height="18"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>
                <svg class="mute-icon" viewBox="0 0 24 24" width="18" height="18" style="display:none;"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/></svg>
              </button>
              <button type="button" class="video-btn video-fullscreen-btn" aria-label="Fullscreen">
                <svg class="fs-icon" viewBox="0 0 24 24" width="18" height="18"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>
              </button>
            </div>
          </div>
        </div>`;
    }

    state.pos += match[0].length;
    return true;
  });

  eleventyConfig.setLibrary("md", md);

  return {
    templateFormats: ["md", "njk", "liquid"],

    // If your site lives in a different subdirectory, change this.
    // Leading or trailing slashes are all normalized away, so don’t worry about it.
    // If you don’t have a subdirectory, use "" or "/" (they do the same thing)
    // This is only used for URLs (it does not affect your file structure)
    pathPrefix: "/",
    markdownTemplateEngine: "liquid",
    htmlTemplateEngine: "njk",
    dataTemplateEngine: "njk",
    dir: {
      input: ".",
      includes: "_includes",
      data: "_data",
      output: "_site"
    }
  };
};
