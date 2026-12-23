// Explicit local asset allowlist scoped under /blog/assets/ to eliminate route collisions
// when mounted on buildguild.gg. Never resolve an arbitrary request path on the filesystem.
export const ASSET_PREFIX = '/blog/assets';

export const assets = new Map([
  ['/blog/assets/account-header.js', ['public/account-header.js', 'text/javascript; charset=utf-8']],
  ['/blog/assets/app.mjs', ['public/app.mjs', 'text/javascript; charset=utf-8']],
  ['/blog/assets/core.mjs', ['lib/core.mjs', 'text/javascript; charset=utf-8']],
  ['/blog/assets/ip-guard.mjs', ['lib/ip-guard.mjs', 'text/javascript; charset=utf-8']],
  ['/blog/assets/rarity.mjs', ['lib/rarity.mjs', 'text/javascript; charset=utf-8']],
  ['/blog/assets/style.css', ['public/style.css', 'text/css; charset=utf-8']],
  ['/blog/assets/css/site.css', ['public/assets/css/site.css', 'text/css; charset=utf-8']],
  ['/blog/assets/js/theme.js', ['public/assets/js/theme.js', 'text/javascript; charset=utf-8']],
  ['/blog/assets/js/site-controls.js', ['public/assets/js/site-controls.js', 'text/javascript; charset=utf-8']],
  ['/blog/assets/brand/bg-crest.svg', ['public/assets/brand/bg-crest.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/crest/bg-crest-light.svg', ['public/assets/brand/crest/bg-crest-light.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-alchemist.svg', ['public/assets/brand/runes/rune-alchemist.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-anvil.svg', ['public/assets/brand/runes/rune-anvil.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-artificer.svg', ['public/assets/brand/runes/rune-artificer.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-assayer.svg', ['public/assets/brand/runes/rune-assayer.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-book.svg', ['public/assets/brand/runes/rune-book.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-engraver.svg', ['public/assets/brand/runes/rune-engraver.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-flamekeeper.svg', ['public/assets/brand/runes/rune-flamekeeper.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-lens.svg', ['public/assets/brand/runes/rune-lens.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-party.svg', ['public/assets/brand/runes/rune-party.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-quartermaster.svg', ['public/assets/brand/runes/rune-quartermaster.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-smith.svg', ['public/assets/brand/runes/rune-smith.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-spark.svg', ['public/assets/brand/runes/rune-spark.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/brand/runes/rune-warden.svg', ['public/assets/brand/runes/rune-warden.svg', 'image/svg+xml; charset=utf-8']],
  ['/blog/assets/fonts/archivo-latin.woff2', ['public/assets/fonts/archivo-latin.woff2', 'font/woff2']],
  ['/blog/assets/fonts/jetbrains-mono-500.woff2', ['public/assets/fonts/jetbrains-mono-500.woff2', 'font/woff2']],
  ['/blog/assets/fonts/jetbrains-mono-600.woff2', ['public/assets/fonts/jetbrains-mono-600.woff2', 'font/woff2']],
]);
