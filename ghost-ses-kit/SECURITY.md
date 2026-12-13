# Security

This is an alpha setup tool, not an official Ghost®/AWS service. It has no web
setup endpoint and never asks a publication to hold AWS provisioning credentials.
Use an authorized AWS profile/role for bootstrap; only the scoped runtime key is
placed in generated Ghost/bridge configuration.

Generated instance directories contain live credentials and private deployment
files. Keep them out of public repositories, release archives and issue reports.
The release builder whitelists source files and includes only public upstream
source; it never packages a generated instance directory.

The bridge/database belong on a private network with no public host port/router.
Protect the bridge API key and database as production data. Check upstream bridge
security updates and retest the pinned source before changing its version.

Once a public repository is created, report security issues through its private
security-advisory facility. Include versions and a credential-free reproduction.
Do not post AWS keys, database URLs, member data or rendered secret configuration.

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
