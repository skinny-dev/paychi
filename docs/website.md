# Website (apps/web)

- Pages: `apps/web/public/index.html` (hero + products). Persian is the default (`lang="fa"`, RTL); the language switch stores `paychi-lang` (`fa`/`en`) and the theme switch `paychi-theme` (`light`/`dark`, absent = system) in localStorage. The client portal uses the same keys.
- Fonts: `/fonts/fonts.css` (shared). English uses Google Sans Flex from Google Fonts. Persian uses YekanBakh, a licensed font that must **not** be committed (this repo is public).

## Installing the YekanBakh files on the server

The web container serves `/data/static` (`WEB_PRIVATE_STATIC`), that is `PAYCHI_DATA_DIR/static` on the server, before `apps/web/public` (a file there wins). It lives outside `/opt/paychi` because each deploy moves the code folder into a backup. Put the five files there (readable by uid 1000, like `paychi.json`):

```
/opt/paychi-data/static/fonts/yekanbakh/YekanBakhFaNum-{Regular,SemiBold,Bold,ExtraBold,Black}.woff2
```

They are in the project files at `website/fonts/yekanbakh/`. Without them the site still works and Persian falls back to Vazirmatn.

## Brand icons

Every product in the popular section (bot grid, website `/api/popular`) has a brand with a `.png` icon; products without one stay out of it until an admin links a brand (`/brands`, `/brand <product id> <slug>`). Brands are in the `brands` table; the starter list is `packages/core/src/db/brands.ts` and is added on start (missing ones only). Products are linked to brands by site.

The icons in `apps/web/public/brands/<slug>.png` are placeholders (the brand's first letter on its colour, 256×256), safe for a public repo. To use a real logo, put a 256×256 PNG at `/opt/paychi-data/static/brands/<slug>.png` on the server; it replaces the placeholder with no deploy. Logos are other companies' trademarks, so keep them out of git.
