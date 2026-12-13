# Website (apps/web)

- Pages: `apps/web/public/index.html` (hero + products). Persian is the default (`lang="fa"`, RTL); the language switch stores `paychi-lang` (`fa`/`en`) and the theme switch `paychi-theme` (`light`/`dark`, absent = system) in localStorage. The client portal uses the same keys.
- Fonts: `/fonts/fonts.css` (shared). English uses Google Sans Flex from Google Fonts. Persian uses YekanBakh, a licensed font that must **not** be committed (this repo is public).

## Installing the YekanBakh files on the server

The web container serves `/app/private-static` (mounted from `./private-static` next to `docker-compose.yml`) after `apps/web/public`. Put the five files there:

```
/opt/paychi/private-static/fonts/yekanbakh/YekanBakhFaNum-{Regular,SemiBold,Bold,ExtraBold,Black}.woff2
```

They are in the project files at `website/fonts/yekanbakh/`. Without them the site still works and Persian falls back to Vazirmatn.
