// Markdown posts -> static site (_site/): post pages, an index, feed.xml and the
// RightPlace Channel document channel.json.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";
import { Marked } from "marked";

export const KINDS = ["update", "tip", "release", "dev-log", "security"];
export const RP_NS = "https://rightplace.app/ns/feed/1";
const SUMMARY_LENGTH = 300;
const MAX_CATEGORY = 40;
const MAX_TAGS = 10;
const MAX_TAG = 30;
const MAX_APPLETS = 100;
const APPLET_ID = /^@[^/\s]+\/[^/\s]+$/;

// XML 1.0 forbids most control characters even when escaped.
const stripControl = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
const escapeXml = (s) =>
  stripControl(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cdata = (s) => `<![CDATA[${stripControl(s).replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;

/** Absolute URL for a value that may be relative to the site root. */
function absoluteUrl(value, baseUrl) {
  return new URL(value, `${baseUrl}/`).href;
}

function plainText(html) {
  return html
    // marked already puts newlines between blocks, so inline tags add no space.
    .replace(/<br\s*\/?>|<\/t[dh]>/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function renderBody(markdown, baseUrl) {
  const marked = new Marked({
    walkTokens(token) {
      // Post pages live in posts/<slug>/ and feed readers have no base URL,
      // so relative targets are made absolute. In-page anchors are kept.
      if ((token.type === "link" || token.type === "image") && !token.href.startsWith("#")) {
        token.href = absoluteUrl(token.href, baseUrl);
      }
    },
  });
  return marked.parse(markdown);
}

function readPost(postsDir, file, baseUrl) {
  const fail = (message) => {
    throw new Error(`posts/${file}: ${message}`);
  };
  let parsed;
  try {
    // The options object disables gray-matter's content cache.
    parsed = matter(readFileSync(join(postsDir, file), "utf8"), {});
  } catch (error) {
    fail(`invalid frontmatter: ${error.message}`);
  }
  const { data, content } = parsed;
  if (data.draft === true) return null;

  if (typeof data.title !== "string" || !data.title.trim()) fail("missing title");
  if (!data.date) fail("missing date");
  const date = new Date(data.date);
  if (Number.isNaN(date.getTime())) fail(`invalid date "${data.date}"`);
  const kind = data.kind ?? "dev-log";
  if (!KINDS.includes(kind)) fail(`unknown kind "${kind}" (expected ${KINDS.join(", ")})`);

  const label = (value, max, what) => {
    const out = typeof value === "string" ? value.trim() : "";
    if (!out || [...out].length > max) fail(`${what} must be 1 to ${max} characters of text`);
    return out;
  };
  const category =
    data.category === undefined || data.category === null ? undefined : label(data.category, MAX_CATEGORY, "category");
  if (data.tags !== undefined && data.tags !== null && !Array.isArray(data.tags)) fail("tags must be a list");
  // Case-insensitive duplicates are dropped; the first spelling stays.
  const byLower = new Map();
  for (const value of data.tags ?? []) {
    const tag = label(value, MAX_TAG, "tag");
    if (!byLower.has(tag.toLowerCase())) byLower.set(tag.toLowerCase(), tag);
  }
  const tags = [...byLower.values()];
  if (tags.length > MAX_TAGS) fail(`at most ${MAX_TAGS} tags`);

  const images = (data.images ?? []).map((image) => {
    const path = resolve(postsDir, String(image));
    if (!path.startsWith(resolve(postsDir, "assets") + sep) || !existsSync(path) || !statSync(path).isFile()) {
      fail(`image not found under posts/assets: ${image}`);
    }
    return absoluteUrl(String(image).split("/").map(encodeURIComponent).join("/"), baseUrl);
  });

  const links = (data.links ?? []).map((link) => {
    if (!link?.url) fail("every link needs a url");
    return {
      url: absoluteUrl(String(link.url), baseUrl),
      title: link.title ? String(link.title) : undefined,
      description: link.description ? String(link.description) : undefined,
      image: link.image ? absoluteUrl(String(link.image), baseUrl) : undefined,
    };
  });

  // `link` is what a reader opens from the post; default is the post's own page.
  let link;
  if (data.link !== undefined && data.link !== null && data.link !== "") {
    try {
      link = new URL(String(data.link), `${baseUrl}/`);
    } catch {
      fail(`link must be an http or https address: ${data.link}`);
    }
    if (link.protocol !== "http:" && link.protocol !== "https:") {
      fail(`link must be an http or https address: ${data.link}`);
    }
    link = link.href;
  }

  const slug = file.slice(0, -".md".length);
  const markdown = content.trim();
  const html = renderBody(markdown, baseUrl);
  const text = plainText(html);
  const summary = data.summary
    ? String(data.summary)
    : text.length > SUMMARY_LENGTH
      ? `${text.slice(0, SUMMARY_LENGTH).trimEnd()}…`
      : text;

  return {
    slug,
    url: `${baseUrl}/posts/${encodeURIComponent(slug)}/`,
    link,
    title: data.title.trim(),
    date,
    author: data.author ? String(data.author) : "",
    kind,
    category,
    tags,
    summary,
    markdown,
    html,
    images,
    links,
    applet: data.applet ? String(data.applet) : undefined,
    version: data.version ? String(data.version) : undefined,
  };
}

function feedItem(post) {
  const attr = (name, value) => (value ? ` ${name}="${escapeXml(value)}"` : "");
  return [
    "    <item>",
    `      <title>${escapeXml(post.title)}</title>`,
    `      <link>${escapeXml(post.link ?? post.url)}</link>`,
    `      <guid isPermaLink="true">${escapeXml(post.url)}</guid>`,
    `      <pubDate>${post.date.toUTCString()}</pubDate>`,
    post.author && `      <dc:creator>${escapeXml(post.author)}</dc:creator>`,
    // Plain readers get the category first, then each tag.
    ...[post.category, ...post.tags].filter(Boolean).map((name) => `      <category>${escapeXml(name)}</category>`),
    `      <description>${escapeXml(post.summary)}</description>`,
    `      <content:encoded>${cdata(post.html)}</content:encoded>`,
    `      <rp:kind>${post.kind}</rp:kind>`,
    post.category && `      <rp:category>${escapeXml(post.category)}</rp:category>`,
    ...post.tags.map((tag) => `      <rp:tag>${escapeXml(tag)}</rp:tag>`),
    `      <rp:markdown>${cdata(post.markdown)}</rp:markdown>`,
    ...post.images.map((url) => `      <rp:image url="${escapeXml(url)}"/>`),
    ...post.links.map(
      (link) =>
        `      <rp:link${attr("url", link.url)}${attr("title", link.title)}${attr("description", link.description)}${attr("image", link.image)}/>`,
    ),
    post.applet && `      <rp:applet id="${escapeXml(post.applet)}"/>`,
    post.version && `      <rp:version>${escapeXml(post.version)}</rp:version>`,
    "    </item>",
  ]
    .filter(Boolean)
    .join("\n");
}

function feedXml(config, posts, now) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:rp="${RP_NS}">
  <channel>
    <title>${escapeXml(config.title)}</title>
    <link>${escapeXml(config.baseUrl)}/</link>
    <description>${escapeXml(config.description)}</description>
    <lastBuildDate>${now.toUTCString()}</lastBuildDate>
${posts.map(feedItem).join("\n")}
  </channel>
</rss>
`;
}

const MAX_SUMMARY = 200;
const MAX_DESCRIPTION = 2000;

const clip = (text, max) => {
  const chars = [...String(text).trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};

/**
 * One item per Applet kept in this repository under `applets/<folder>/`: id,
 * name, version (the current release when the folder has release/index.json),
 * summary, description, the Channel's `repository` and the folder as `path`.
 */
function folderApplets(root, repository) {
  const dir = join(root, "applets");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((folder) => {
      const path = `applets/${folder}`;
      const fail = (message) => {
        throw new Error(`${path}: ${message}`);
      };
      const manifest = join(dir, folder, "applet.json");
      if (!existsSync(manifest)) fail("no applet.json");
      if (!repository) fail("channel.repository in site.config.json is required for Applets kept under applets/");
      const applet = JSON.parse(readFileSync(manifest, "utf8"));
      let version = applet.version;
      const index = join(dir, folder, "release", "index.json");
      if (existsSync(index)) version = JSON.parse(readFileSync(index, "utf8")).current ?? version;
      const item = { id: applet.id, name: applet.name, repository: repository.replace(/\/+$/, ""), path };
      if (version) item.version = version;
      if (applet.description?.trim()) {
        item.summary = clip(applet.description, MAX_SUMMARY);
        item.description = clip(applet.description, MAX_DESCRIPTION);
      }
      return item;
    });
}

/**
 * The Applets of the Channel, checked with the rules RightPlace reads them by:
 * the Applets kept under `applets/`, then the items of applets.json. An
 * applets.json item with the id of a folder Applet adds to it and wins per
 * field (an icon, images, a homepage, a better summary).
 */
function readApplets(root, baseUrl, repository) {
  const listed = JSON.parse(readFileSync(join(root, "applets.json"), "utf8"));
  if (!Array.isArray(listed)) throw new Error("applets.json: expected an array");
  const items = folderApplets(root, repository);
  const fromFolders = items.length;
  for (const entry of listed) {
    const same = items.slice(0, fromFolders).findIndex((item) => item.id === entry?.id);
    if (same === -1) items.push(entry);
    else items[same] = { ...items[same], ...entry };
  }
  if (items.length > MAX_APPLETS) throw new Error(`applets.json: at most ${MAX_APPLETS} items`);
  items.forEach((item, index) => {
    const fail = (message) => {
      throw new Error(`applets.json: item ${index + 1}${item?.id ? ` (${item.id})` : ""}: ${message}`);
    };
    const text = (key) => typeof item?.[key] === "string" && item[key].trim() !== "";
    for (const key of ["id", "name", "repository"]) if (!text(key)) fail(`missing ${key}`);
    if (!APPLET_ID.test(item.id.trim())) fail("id must be @author/slug");
    for (const key of ["summary", "icon", "homepage"]) {
      if (item[key] !== undefined && !text(key)) fail(`${key} must be a non-empty string`);
    }
    const protocol = (key) => {
      try {
        return new URL(item[key], `${baseUrl}/`).protocol;
      } catch {
        return fail(`invalid ${key} URL`);
      }
    };
    if (protocol("repository") !== "https:") fail("repository must be https");
    for (const key of ["icon", "homepage"]) {
      if (item[key] && !["http:", "https:"].includes(protocol(key))) fail(`${key} must be http or https`);
    }
    // A relative icon is a file this site publishes, under icons/.
    if (item.icon && !/^[a-z][a-z0-9+.-]*:/i.test(item.icon)) {
      const path = resolve(root, item.icon);
      if (!path.startsWith(resolve(root, "icons") + sep) || !existsSync(path)) fail(`icon not found under icons/: ${item.icon}`);
    }
  });
  return items;
}

/** The optional `thumbnail` and `repository` of the channel, as RightPlace reads them. */
function checkChannel(root, { thumbnail, repository }, baseUrl) {
  const fail = (message) => {
    throw new Error(`site.config.json: ${message}`);
  };
  if (thumbnail !== undefined) {
    let url;
    try {
      url = new URL(thumbnail, `${baseUrl}/`);
    } catch {
      fail(`invalid channel.thumbnail: ${thumbnail}`);
    }
    if (typeof thumbnail !== "string" || !["http:", "https:"].includes(url.protocol)) {
      fail(`channel.thumbnail must be http or https: ${thumbnail}`);
    }
    // A relative thumbnail is a file this site publishes, under icons/.
    if (!/^[a-z][a-z0-9+.-]*:/i.test(thumbnail)) {
      const path = resolve(root, thumbnail);
      if (!path.startsWith(resolve(root, "icons") + sep) || !existsSync(path)) {
        fail(`channel.thumbnail not found under icons/: ${thumbnail}`);
      }
    }
  }
  if (repository !== undefined && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(repository)) {
    fail(`channel.repository must be https://github.com/<owner>/<repo>: ${repository}`);
  }
}

function channelJson(config, applets) {
  const document = {
    rightplace_channel: 1,
    ...config.channel,
    sections: [
      { type: "posts", feed: "feed.xml" },
      { type: "applets", items: applets },
    ],
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

const STYLE =
  "body{font-family:system-ui,sans-serif;line-height:1.6;max-width:42rem;margin:0 auto;padding:2rem 1rem;color-scheme:light dark}img{max-width:100%;height:auto}pre{overflow:auto}";

const day = (date) => date.toISOString().slice(0, 10);

function page(config, title, body) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeXml(title)}</title>
<link rel="alternate" type="application/rss+xml" title="${escapeXml(config.title)}" href="${escapeXml(config.baseUrl)}/feed.xml">
<style>${STYLE}</style>
</head>
<body>
${body}
</body>
</html>
`;
}

function postPage(config, post) {
  const images = post.images.map((url) => `<p><img src="${escapeXml(url)}" alt=""></p>`).join("\n");
  const links = post.links.length
    ? `<ul>\n${post.links.map((l) => `<li><a href="${escapeXml(l.url)}">${escapeXml(l.title ?? l.url)}</a></li>`).join("\n")}\n</ul>`
    : "";
  const byline = [day(post.date), post.author].filter(Boolean).map(escapeXml).join(" · ");
  return page(
    config,
    post.title,
    `<p><a href="${escapeXml(config.baseUrl)}/">${escapeXml(config.title)}</a></p>
<article>
<h1>${escapeXml(post.title)}</h1>
<p>${byline}</p>
${post.html}${images}
${links}
</article>`,
  );
}

function indexPage(config, posts) {
  const items = posts
    .map((p) => `<li>${day(p.date)} <a href="${escapeXml(p.url)}">${escapeXml(p.title)}</a></li>`)
    .join("\n");
  return page(config, config.title, `<h1>${escapeXml(config.title)}</h1>\n<ul>\n${items}\n</ul>`);
}

/** Build the site under `root` into `outDir` and return the published posts, newest first. */
export function build({ root, outDir = join(root, "_site"), now = new Date() }) {
  const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
  config.baseUrl = config.baseUrl.replace(/\/+$/, "");
  const postsDir = join(root, "posts");
  if (!config.channel?.name?.trim()) throw new Error("site.config.json: channel.name is required");
  checkChannel(root, config.channel, config.baseUrl);
  const applets = readApplets(root, config.baseUrl, config.channel.repository);
  const posts = readdirSync(postsDir)
    .filter((file) => file.endsWith(".md"))
    .map((file) => readPost(postsDir, file, config.baseUrl))
    .filter(Boolean)
    .sort((a, b) => b.date - a.date || (a.slug < b.slug ? -1 : 1));

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  if (existsSync(join(postsDir, "assets"))) {
    cpSync(join(postsDir, "assets"), join(outDir, "assets"), { recursive: true });
  }
  if (existsSync(join(root, "icons"))) {
    cpSync(join(root, "icons"), join(outDir, "icons"), { recursive: true });
  }
  for (const post of posts) {
    const dir = join(outDir, "posts", post.slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), postPage(config, post));
  }
  writeFileSync(join(outDir, "index.html"), indexPage(config, posts));
  writeFileSync(join(outDir, "feed.xml"), feedXml(config, posts.slice(0, config.feedLimit ?? 50), now));
  writeFileSync(join(outDir, "channel.json"), channelJson(config, applets));
  return posts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const posts = build({ root: fileURLToPath(new URL("..", import.meta.url)) });
    console.log(`Built ${posts.length} post(s) into _site/`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
