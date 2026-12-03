export function lockedRecord($, url) {
  const locked = $('[data-payload][data-public-title]').first()
  if (!locked.length) return null
  const tags = locked.attr('data-public-tags') ?? ''
  return {
    url,
    title: locked.attr('data-public-title'),
    section: '',
    crumbs: 'Blog',
    kind: 'blog',
    text: `Password protected post. ${tags}`.trim(),
    words: 0,
    locked: true,
  }
}
