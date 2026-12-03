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

```bash
npm run new:post -- "Post title" --kind technical --tags agents,design
npm run new:design -- "System design title" --tags a,b --protected
npm run new:doc -- "Page title" --topic slack-relay
```

`new:design` creates a draft system design skeleton from `templates/system-design.md`. Fill in the **Owner points**, then have the sections expanded in rounds as described in the `lean-engineering-post` skill in the `daizhixia3235/docs` hub. Leave out `--protected` for an open post. A draft is left out of the built site.

Both commands copy a template from `templates/` into the right folder with the correct front matter and the same structure as the first engineering post: lead paragraph, diagram, approach, note, costs and related links. Replace every `TODO`, then run `npm run check:content`. The build runs the same check and fails on leftover `TODO` text, descriptions outside 40 to 200 characters, posts without tags, and front matter that does not match the schema. Because the layout, contents sidebar, share row, related block, social card and structured data come from the shared layouts, a new post or doc looks like the first one without any extra work.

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

- The build encrypts that post's title, description and body (`scripts/protect-pages.mjs`, AES-GCM with a key derived from the password). The browser decrypts it after you type the password.
- The post is left out of the home page, blog list, tag pages, previous and next links, RSS, search, the sitemap and social images, and asks search engines not to index it. Open it by its URL, `/docs/blog/<file-name>/`.
- The password is `000000` unless `PROTECT_PASSWORD` is set when building.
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
