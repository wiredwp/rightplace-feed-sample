import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { build } from "./build.mjs";

const BASE = "https://feed.example.test/news";
const roots = [];

function site(files, config = {}) {
  const root = mkdtempSync(join(tmpdir(), "dev-feed-"));
  roots.push(root);
  const all = {
    "site.config.json": JSON.stringify({
      title: "T",
      description: "D",
      baseUrl: `${BASE}/`,
      feedLimit: 50,
      channel: { name: "N", description: "D", publisher: { name: "P" } },
      ...config,
    }),
    "applets.json": "[]",
    ...files,
  };
  mkdirSync(join(root, "posts"), { recursive: true });
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const post = (front, body = "Body.") => `---\n${front}\n---\n\n${body}\n`;
const read = (root, path) => readFileSync(join(root, "_site", path), "utf8");

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("writes the feed, index, post page and assets with absolute URLs", () => {
  const root = site({
    "posts/a.md": post(
      'title: "A & B"\ndate: 2026-12-02\nauthor: Ann\nkind: tip\nimages: ["assets/a/x y.png"]\nlinks:\n  - url: "https://youtu.be/abc"\n    title: "Watch \\"it\\""\napplet: "@rightplace/docs"\nversion: "0.15.0"',
      "Hello **world** ]]> [more](assets/a/x.txt)",
    ),
    "posts/assets/a/x y.png": "png",
  });
  build({ root });
  const feed = read(root, "feed.xml");
  assert.match(feed, /<title>A &amp; B<\/title>/);
  assert.match(feed, new RegExp(`<link>${BASE}/posts/a/</link>`));
  assert.match(feed, new RegExp(`<guid isPermaLink="true">${BASE}/posts/a/</guid>`));
  assert.match(feed, /<pubDate>Wed, 02 Dec 2026 00:00:00 GMT<\/pubDate>/);
  assert.match(feed, /<dc:creator>Ann<\/dc:creator>/);
  assert.match(feed, /<rp:kind>tip<\/rp:kind>/);
  assert.ok(feed.includes("Hello **world** ]]]]><![CDATA[>"));
  assert.ok(feed.includes(`<rp:image url="${BASE}/assets/a/x%20y.png"/>`));
  assert.ok(feed.includes('<rp:link url="https://youtu.be/abc" title="Watch &quot;it&quot;"/>'));
  assert.ok(feed.includes('<rp:applet id="@rightplace/docs"/>'));
  assert.ok(feed.includes("<rp:version>0.15.0</rp:version>"));
  assert.ok(feed.includes(`href="${BASE}/assets/a/x.txt"`));
  assert.ok(read(root, "posts/a/index.html").includes("<strong>world</strong>"));
  assert.ok(read(root, "index.html").includes('rel="alternate" type="application/rss+xml"'));
  assert.ok(existsSync(join(root, "_site/assets/a/x y.png")));
});

test("defaults kind and summary, skips drafts", () => {
  const root = site({
    "posts/a.md": post("title: A\ndate: 2026-12-01", `Some *text*. ${"word ".repeat(100)}`),
    "posts/d.md": post("title: Draft\ndate: 2026-12-02\ndraft: true"),
  });
  assert.deepEqual(build({ root }).map((p) => p.slug), ["a"]);
  const feed = read(root, "feed.xml");
  assert.match(feed, /<rp:kind>dev-log<\/rp:kind>/);
  const summary = feed.match(/<description>(Some text\.[^<]*)<\/description>/)[1];
  assert.ok(summary.endsWith("…") && summary.length <= 301);
  assert.ok(!feed.includes("Draft"));
  assert.ok(!existsSync(join(root, "_site/posts/d")));
});

test("sorts by date then slug and limits the feed but not the index", () => {
  const root = site(
    {
      "posts/b.md": post("title: Bee\ndate: 2026-12-02"),
      "posts/a.md": post("title: Ay\ndate: 2026-12-02"),
      "posts/c.md": post("title: Sea\ndate: 2026-12-03T10:00:00Z"),
    },
    { feedLimit: 2 },
  );
  assert.deepEqual(build({ root }).map((p) => p.slug), ["c", "a", "b"]);
  assert.equal(read(root, "feed.xml").match(/<item>/g).length, 2);
  assert.ok(read(root, "index.html").includes("Bee"));
});

for (const [name, front] of [
  ["missing title", "date: 2026-12-02"],
  ["missing date", "title: A"],
  ["invalid date", "title: A\ndate: soon"],
  ["unknown kind", "title: A\ndate: 2026-12-02\nkind: promo"],
  ["image not found", 'title: A\ndate: 2026-12-02\nimages: ["assets/none.png"]'],
  ["image not found", 'title: A\ndate: 2026-12-02\nimages: ["../site.config.json"]'],
]) {
  test(`fails and names the file: ${name}`, () => {
    const root = site({ "posts/bad.md": post(front) });
    assert.throws(() => build({ root }), new RegExp(`posts/bad\\.md: .*${name}`));
  });
}

test("link sets what the post opens; the guid stays the post page", () => {
  const root = site({
    "posts/a.md": post('title: A\ndate: 2026-12-02\nlink: "https://example.com/release?x=1&y=2"'),
    "posts/b.md": post('title: B\ndate: 2026-12-01\nlink: "posts/a/"'),
  });
  build({ root });
  const feed = read(root, "feed.xml");
  assert.ok(feed.includes("<link>https://example.com/release?x=1&amp;y=2</link>"));
  assert.ok(feed.includes(`<link>${BASE}/posts/a/</link>`));
  assert.ok(feed.includes(`<guid isPermaLink="true">${BASE}/posts/a/</guid>`));
  assert.ok(feed.includes(`<guid isPermaLink="true">${BASE}/posts/b/</guid>`));
});

for (const bad of ["javascript:alert(1)", "mailto:a@b.c"]) {
  test(`fails on a link that is not http or https: ${bad}`, () => {
    const root = site({ "posts/bad.md": post(`title: A\ndate: 2026-12-02\nlink: "${bad}"`) });
    assert.throws(() => build({ root }), /posts\/bad\.md: link must be an http or https address/);
  });
}

test("accepts the security kind", () => {
  const root = site({ "posts/a.md": post("title: A\ndate: 2026-12-02\nkind: security") });
  build({ root });
  assert.match(read(root, "feed.xml"), /<rp:kind>security<\/rp:kind>/);
});

test("writes category and tags, category first in plain <category>", () => {
  const root = site({
    "posts/a.md": post('title: A\ndate: 2026-12-02\nkind: tip\ncategory: " R&D "\ntags: ["sync", "Docs", "SYNC"]'),
  });
  build({ root });
  const feed = read(root, "feed.xml");
  assert.deepEqual([...feed.matchAll(/<category>([^<]*)<\/category>/g)].map((m) => m[1]), ["R&amp;D", "sync", "Docs"]);
  assert.ok(feed.includes("<rp:category>R&amp;D</rp:category>"));
  assert.deepEqual([...feed.matchAll(/<rp:tag>([^<]*)<\/rp:tag>/g)].map((m) => m[1]), ["sync", "Docs"]);
});

test("writes no category elements without category or tags", () => {
  const root = site({ "posts/a.md": post("title: A\ndate: 2026-12-02") });
  build({ root });
  assert.ok(!/<(rp:)?(category|tag)>/.test(read(root, "feed.xml")));
});

for (const [message, front] of [
  ["category must be", 'category: ""'],
  ["category must be", `category: "${"c".repeat(41)}"`],
  ["tags must be a list", "tags: sync"],
  ["tag must be", `tags: ["${"t".repeat(31)}"]`],
  ["at most 10 tags", `tags: [${Array.from({ length: 11 }, (_, i) => `"t${i}"`)}]`],
]) {
  test(`fails and names the file: ${message}`, () => {
    const root = site({ "posts/bad.md": post(`title: A\ndate: 2026-12-02\n${front}`) });
    assert.throws(() => build({ root }), new RegExp(`posts/bad\\.md: ${message}`));
  });
}

test("writes the channel thumbnail and repository into channel.json", () => {
  const channel = { name: "N", thumbnail: "icons/t.png", repository: "https://github.com/a/b" };
  const root = site({ "icons/t.png": "png" }, { channel });
  build({ root });
  const document = JSON.parse(read(root, "channel.json"));
  assert.equal(document.thumbnail, "icons/t.png");
  assert.equal(document.repository, "https://github.com/a/b");
  assert.ok(existsSync(join(root, "_site/icons/t.png")));
});

for (const [message, extra] of [
  ["channel.thumbnail not found", { thumbnail: "icons/none.png" }],
  ["channel.thumbnail must be", { thumbnail: "javascript:alert(1)" }],
  ["channel.repository must be", { repository: "https://gitlab.com/a/b" }],
]) {
  test(`fails on a bad channel field: ${message}`, () => {
    const root = site({}, { channel: { name: "N", ...extra } });
    assert.throws(() => build({ root }), new RegExp(`site\\.config\\.json: ${message}`));
  });
}

const applet = { id: "@a/one", name: "One", repository: "https://github.com/a/one" };

test("writes channel.json with the posts and applets sections", () => {
  const items = [{ ...applet, icon: "icons/one.png", summary: "S" }];
  const root = site({ "applets.json": JSON.stringify(items), "icons/one.png": "png" });
  build({ root });
  assert.deepEqual(JSON.parse(read(root, "channel.json")), {
    rightplace_channel: 1,
    name: "N",
    description: "D",
    publisher: { name: "P" },
    sections: [
      { type: "posts", feed: "feed.xml" },
      { type: "applets", items },
    ],
  });
  assert.ok(existsSync(join(root, "_site/icons/one.png")));
});

for (const [message, entry] of [
  ["missing name", { ...applet, name: "" }],
  ["missing repository", { id: "@a/one", name: "One" }],
  ["id must be", { ...applet, id: "one" }],
  ["repository must be https", { ...applet, repository: "http://github.com/a/one" }],
  ["homepage must be", { ...applet, homepage: "javascript:alert(1)" }],
  ["icon not found", { ...applet, icon: "icons/none.png" }],
]) {
  test(`fails on a bad applet entry: ${message}`, () => {
    const root = site({ "applets.json": JSON.stringify([applet, entry]) });
    assert.throws(() => build({ root }), new RegExp(`applets\\.json: item 2.*${message}`));
  });
}

const REPO = "https://github.com/a/channel";
const tetris = { id: "@a/tetris", name: "Tetris", version: "0.1.0", description: "Tetris for two." };
const withRepo = { channel: { name: "N", description: "D", publisher: { name: "P" }, repository: REPO } };

test("lists an Applet kept under applets/<folder> with the Channel repository and its path", () => {
  const root = site(
    {
      "applets/tetris/applet.json": JSON.stringify(tetris),
      "applets/tetris/release/index.json": JSON.stringify({ current: "0.2.0" }),
    },
    withRepo,
  );
  build({ root });
  assert.deepEqual(JSON.parse(read(root, "channel.json")).sections[1].items, [
    {
      id: "@a/tetris",
      name: "Tetris",
      repository: REPO,
      path: "applets/tetris",
      version: "0.2.0",
      summary: "Tetris for two.",
      description: "Tetris for two.",
    },
  ]);
});

test("an applets.json item with the same id adds to the folder Applet", () => {
  const root = site(
    {
      "applets/tetris/applet.json": JSON.stringify(tetris),
      "applets.json": JSON.stringify([{ id: "@a/tetris", summary: "Better.", icon: "icons/t.png" }, applet]),
      "icons/t.png": "png",
    },
    withRepo,
  );
  build({ root });
  const [first, second] = JSON.parse(read(root, "channel.json")).sections[1].items;
  assert.equal(first.summary, "Better.");
  assert.equal(first.icon, "icons/t.png");
  assert.equal(first.version, "0.1.0");
  assert.deepEqual(second, applet);
});

test("fails on an applets/ folder without applet.json", () => {
  const root = site({ "applets/tetris/README.md": "x" }, withRepo);
  assert.throws(() => build({ root }), /applets\/tetris: no applet\.json/);
});

test("fails on a folder Applet when the Channel has no repository", () => {
  const root = site({ "applets/tetris/applet.json": JSON.stringify(tetris) });
  assert.throws(() => build({ root }), /channel\.repository in site\.config\.json is required/);
});
