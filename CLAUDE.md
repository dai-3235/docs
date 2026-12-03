# docs

This repo holds the actual docs. Task management lives in the hub repo `daizhixia3235/docs` (local: `/Users/fredbot/agent-work/docs`).

## Conventions

- Tasks are GitHub issues in `daizhixia3235/docs` labelled `repo:docs`; use `gh --repo daizhixia3235/docs`.
- Follow the hub's conventions in its `docs/agents/` (`issue-tracker.md`, `triage-labels.md`, `domain.md`) and use the `mattpocock-skills` engineering skills.
- Domain docs are single-context: `GLOSSARY.md` and `docs/adr/` at this repo's root. Use glossary terms; flag conflicts with ADRs.

## Site

The repo is an Astro and Starlight site deployed to GitHub Pages. Layout, writing rules and commands are in `README.md`. Work on a branch and open a PR. Personal blog posts (`kind: personal`) are public once merged, so only add them when the user asks.

## Adding content

Always start from the generator, which lives in the hub with the templates: in `/Users/fredbot/agent-work/docs` run `npm run new:post -- "Title" --repo docs --tags a,b` for blog posts, `npm run new:design -- "Title" --repo docs --tags a,b` for any system design post (add `--protected` for a password), or `npm run new:doc -- "Title" --repo docs --topic <folder>` for docs. Run `npm run check:content` here and open a PR; `TODO` markers are allowed. Do not hand-write front matter or copy styles into a page.

When writing or editing any post or doc, use the `lean-engineering-post` skill. It lives in the hub: read `/Users/fredbot/agent-work/docs/.claude/skills/lean-engineering-post/SKILL.md` before writing, even in a session opened here. Every post must be simple, lean, scale on demand, and describe an efficient, practical solution.
