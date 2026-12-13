# Third-party notices

Gathered Type Marketing source is licensed under the MIT License. See the [root LICENSE](LICENSE) for the project’s copyright and license terms. Third-party components retain their own licenses and notices.

- Ghost® and its bundled Source theme are upstream projects. The Docker build layers contain upstream software and retain the upstream license. The theme build starts from Source bundled with the pinned Ghost image and retains the Source LICENSE in the resulting theme archive. [Ghost source](https://github.com/TryGhost/Ghost) · [Source theme](https://github.com/TryGhost/Source)
- Basecoat CSS 1.1.0 is MIT-licensed by hunvreus. Generated form styles include the upstream [Basecoat license](contests/basecoat-LICENSE.md).
- The Khmer fonts are distributed under the SIL Open Font License 1.1. Individual notices accompany the [font files](typography/assets/).
- The Gathered Type wordmark uses Outfit. Its [SIL OFL 1.1 notice](page-studio/assets/outfit-OFL.txt) accompanies the wordmark assets.

- The optional [Gathered Type SES Bridge](ghost-ses-kit/) is AGPL-3.0-only and includes its [license](ghost-ses-kit/LICENSE), [notice](ghost-ses-kit/NOTICE), bridge patches, and the checksum-verified upstream corresponding source under `ghost-ses-kit/vendor/`. The kit's source release and bridge image build preserve the archive and build source.
- Playwright and its browser container, MySQL, nginx, and Mailpit are fetched separately by Docker or the package manager. Their upstream distributions carry their own licenses.
- The Page Studio image includes the unmodified Oracle MySQL Community `mysqldump` binary from the pinned MySQL image and its upstream license at `/usr/share/doc/mysqldump/LICENSE`. [MySQL source](https://github.com/mysql/mysql-server).

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
