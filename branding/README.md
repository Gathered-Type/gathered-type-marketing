# System email branding

The Docker build applies small, version-specific changes to system email templates and staff links in Ghost®. `BRAND_NAME`, `BRAND_HOME_URL`, and the optional `BRAND_ICON_URL` build arguments control the email presentation. Set Ghost's publication title, logo, and icon in Ghost Admin for the public site.

The signup limiter uses MySQL and keys cooldowns by normalized address. Both patches target the Ghost image pinned in the Dockerfile. Re-run the branding verification and test a subscription on any Ghost upgrade.

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
