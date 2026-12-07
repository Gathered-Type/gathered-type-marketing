# Campaign relay

The relay lets you connect campaign forms hosted on a separate site to Contacts.
Start with the example configuration in `nginx/`. Add a server block for each
forms hostname and restrict each to the matching public campaign route. Use an
exact HTTPS origin in the CORS response and register the same origin and host in
Contacts. Set `COMPANION_UPSTREAM` to the internal Contacts origin.

Build from the main checkout with `docker build -f landing-relay/Dockerfile .`.
The bundled relay answers `/healthz` and rejects other traffic until you configure
a campaign. Keep staff and analytics endpoints internal. Arrange external TLS
and the trusted ingress configuration before enabling a host.
