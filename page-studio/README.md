# Page Studio

Page Studio extends the Ghost® staff interface at `/admin/`. It uses your existing Ghost session and saves native Ghost cards, drafts, and pages. Select **Create a landing page** to start a Book, Campaign, Resource, Contest, Event, or Newsletter workflow. Use Ghost's editor to revise drafts before publishing. Newsletter drafts use Ghost's recipient and sending controls.

Build and activate the [landing theme](../README.md#install-the-landing-theme) before publishing a guided landing page. The public page uses its Ghost slug under the publication origin. Configure the Ghost site logo or title for the theme header. The Studio shell uses `BRAND_NAME` and optional `BRAND_ICON_URL`, `BRAND_LOGO_URL`, and `BRAND_SHOP_URL`.

The book wizard accepts a flat cover and optionally renders [procedural book mockups](../README.md#make-3d-book-mockups). Shop import and assisted drafting are optional server integrations. For shop import, set `SHOP_ORIGIN` and `SHOP_BOOKS_KEY` on Studio to connect to a compatible shop catalog. For drafting, set `OPENROUTER_API_KEY` and optionally `OPENROUTER_MODEL` on Studio. Manual entry works for both. The local network blocks outbound service requests.

To add your own reusable content, maintain Studio's `library.json` and `starters.json` using a private deployment overlay. Keep unpublished content and licensed artwork in your own deployment.

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
