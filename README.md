# Engineering Notes

System designs, runbooks and technical writing, published with Astro and Starlight to GitHub Pages.

Tasks for this repo are tracked in [`daizhixia3235/docs`](https://github.com/daizhixia3235/docs) issues labelled `repo:docs`.

## Layout

- `src/content/docs/`: Starlight docs, one folder per topic (for example `slack-relay/`)
- `src/content/blog/`: blog posts. Frontmatter: `title`, `description`, `pubDate`, `kind` (`technical` or `personal`), `tags`, `draft`
- `src/pages/`: custom landing page and blog pages
- `src/styles/`: theme
- `GLOSSARY.md`, `docs/adr/`: domain terms and decisions

## Add content the same way every time

Templates and the generator live in the `daizhixia3235/docs` hub, together with the `lean-engineering-post` writing skill. Create pages from the hub:

```bash
cd /Users/fredbot/agent-work/docs
npm run new:post -- "Post title" --repo docs --kind technical --tags agents,design
npm run new:design -- "System design title" --repo docs --tags a,b --protected
npm run new:doc -- "Page title" --repo docs --topic slack-relay
```

Run `npm run check:content` here. `TODO` markers are allowed and are published as written. The build runs the same check and fails on descriptions outside 40 to 200 characters, posts without tags, and front matter that does not match the schema in `src/content.config.ts`. A draft is left out of the built site.

## Write

- A doc: add a `.md` file under `src/content/docs/<topic>/` with `title`, `description` and `sidebar.order`.
- A post: add a `.md` file under `src/content/blog/`. Set `draft: true` to keep it unpublished.
- Diagrams: fenced `mermaid` blocks.
- Link between docs with relative links ending in `/`, for example `../runbook/`.

## Search

Search is hybrid. `npm run build` splits every page into sections, then writes a keyword index (MiniSearch) and embeddings from a small quantized model (`Xenova/all-MiniLM-L6-v2`) into `dist/search/`. In the browser the palette (⌘K or `/`) ranks keyword and meaning matches together with synonyms. The model is downloaded at build time into `.cache/models` and loaded lazily the first time search opens. Set `SEARCH_SEMANTIC=0` to build keyword search only.

## Similarity and related content

Every section has a stored embedding, so similarity needs no model download. In the palette, `Tab` or "Find similar" on a result lists the most similar sections elsewhere. At build time each page gets a list of related pages (`dist/search/pages.json`), which the site shows under every doc and post, together with reading time.

## Blog

Posts support tags (`/blog/tags/<tag>/`), a sticky table of contents with scroll tracking, a reading progress bar, copy buttons on code, share links, previous and next links, an RSS feed (`/rss.xml`) and generated social cards (`/og/<post>.png`).

## Protected posts

Add `protected: true` to a blog post's front matter to put a password in front of it. Every other post is unaffected.

- The build encrypts that post's description and body (`scripts/protect-pages.mjs`, AES-GCM with a key derived from the password). The browser decrypts it after you type the password.
- The title, tags and date are public. The post is listed on the home page, blog list, tag pages and previous and next links with a lock icon.
- Search finds it by title and tags only. Its text is not indexed.
- It is left out of RSS, the sitemap and social images, and asks search engines not to index it.
- The password is `000000` unless `PROTECT_PASSWORD` is set when building. The deploy reads it from the repository secret of the same name; one password covers every protected post.
- **This only keeps casual visitors out.** The source file is readable in this public repo, the file name is part of the URL, images are not encrypted, and a six-digit password can be guessed. Do not use it for anything sensitive.
- `npm run dev` shows protected posts without the password. Use `npm run build && npm run preview` to see the lock.
- Text, headings, code, Mermaid diagrams and interactive React components work in a protected post. The components' own code and the data they import are still shipped unencrypted. Starlight docs pages cannot be protected yet.

## Stack

Astro 7 with Starlight, MDX and `astro-icon` (Lucide icons). Design tokens (type scale, spacing, radii, shadows, motion) live in `src/styles/tokens.css`. Code blocks use Expressive Code with the Tokyo Night theme, line numbers and collapsible sections. Markdown gets GitHub-style alerts (`> [!NOTE]`) and external-link marking. Diagrams use Mermaid with the ELK layout engine and `@panzoom/panzoom` for the viewer. Scroll animation uses Motion. `starlight-links-validator` fails the build on broken internal links.

## Workflow diagrams

Flagship workflows use React Flow (`src/components/workflow/Workflow.tsx`) with Lucide icons and a data file (`src/data/workflows.ts`). Each flow has hand-tuned `wide` and `tall` layouts. Visitors can click a step to read it, press Play for a step-by-step walkthrough, switch on Explore to pan and zoom, or go full screen. Use it in an `.mdx` page or an `.astro` page with `<Workflow client:visible flow={taskFlow} />`.

## Themes and diagrams

Light and dark mode plus four accent palettes (violet, ocean, forest, sunset) are switchable from the header. Mermaid diagrams are skinned from the same variables. In a diagram, add `classDef human|store|ops|risk` and `:::store` on a node to colour it by role. Each diagram has an Expand button with zoom and pan.

## Run locally

Needs Node 22.23.4 or newer (see `.nvmrc`).

```bash
npm install
npm run dev
npm run build
```

## Check phone widths

```bash
npm run build
npm run check:overflow
```

`check:overflow` serves `dist/`, opens every page in a real Chrome window fixed at 390 and 320 px (no mobile zoom-out emulation, which hides overflow), scrolls the whole page so lazy islands hydrate, also opens every full-screen diagram overlay on the page, and fails when `document.documentElement.scrollWidth` is wider than the window in any of those states. It needs Chrome; set `CHROME_BIN` if it is not in a standard location.

## Publish

Merging to `main` runs `.github/workflows/deploy.yml`, which builds the site and deploys it to GitHub Pages at `https://dai-3235.github.io/docs/`. The repo's Pages source must be set to GitHub Actions.
