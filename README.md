# RightPlace Feed Sample

A sample RightPlace Channel for testing. Add `https://wiredwp.github.io/rightplace-feed-sample/channel.json` in RightPlace (Home, Edit channels), or subscribe to `https://wiredwp.github.io/rightplace-feed-sample/feed.xml` in any RSS reader.

Posts are Markdown files in `posts/`. A push to `main` publishes them to GitHub
Pages as post pages, an index and one RSS 2.0 `feed.xml`.


## Channel

The build writes `channel.json`, the one address RightPlace reads: the name and
publisher from `channel` in `site.config.json`, the posts feed, and the Applets
listed in `applets.json` (an array, may be empty).

`channel.thumbnail` (optional) is a file under `icons/` or an http(s) address.
`channel.repository` (optional) is `https://github.com/<owner>/<repo>`; its
GitHub stars are shown as the Channel's followers.

An `applets.json` example:

```json
[{ "id": "@author/slug", "name": "Name", "repository": "https://github.com/author/slug",
   "summary": "...", "icon": "icons/slug.png", "homepage": "https://..." }]
```

`id`, `name` and an https `repository` are required. A bad entry fails the build.
Listing an Applet only introduces its repository; it installs and certifies nothing.

## Applets kept in this repository

An Applet's source can live in this repository under `applets/<folder>/`; the
build lists it with no `applets.json` entry. It reads `applet.json` (id, name,
description) and, when the folder has one, `release/index.json` (`current`
becomes `version`). The item carries `repository` (this Channel's
`channel.repository`) and `path` (`applets/<folder>`). An `applets.json` item
with the same `id` adds fields (icon, images, homepage, summary) and wins per
field.

RightPlace does not install from a folder of a repository yet: the row shows,
but From Git reads only the top of a repository. See the design in the
RightPlace repository, `docs/proposals/2026-12-09-applet-in-repository-folder.md`.

## Writing a post

`posts/<slug>.md`; the file name is the slug.

```yaml
---
title: "Required"
date: 2026-12-02            # required; date or full ISO time
author: "Name"
draft: true                 # not built and not in the feed
kind: dev-log               # update | tip | release | dev-log | security (default dev-log)
category: "Changelog"       # optional, 1 to 40 characters
tags: ["sync", "docs"]      # up to 10, 1 to 30 characters each
summary: "..."              # default: first 300 characters of the text
link: "https://..."         # what opens when a reader clicks the post; default: its page here
images: ["assets/<slug>/a.png"]   # files under posts/assets/
links:
  - url: "https://youtu.be/..."
    title: "..."
    description: "..."
    image: "..."
applet: "@rightplace/docs"
version: "0.15.0"
---
```

The build fails, naming the file, on a missing `title` or `date`, an unknown
`kind`, or an image that does not exist.

## Commands

```sh
npm ci
node --test
node scripts/build.mjs   # writes _site/
```

RightPlace-only fields use the namespace `https://rightplace.app/ns/feed/1`
(`rp:`). The feed carries data only; other RSS readers ignore these elements.
