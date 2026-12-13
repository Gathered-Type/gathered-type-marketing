# Contacts

Contacts stores event registrations, contest entries, download activity, and website campaign forms in SQLite. It keeps contact data on the deployment and delegates membership confirmation to Ghost®. Use Ghost Admin and Page Studio to create or edit event and contest settings and review responses.

## Configure a website campaign

For a campaign hosted outside Ghost, mount a private registry file into the `contests` service at `/app/campaigns.json` and recreate the service. The tracked registry is empty. This example registers a single open download:

```json
[
  {
    "site": "field-notes",
    "label": "Field Notes",
    "hosts": ["books.example.com"],
    "gate": "open",
    "locales": ["en", "km"],
    "consentVersion": "2026-01",
    "assets": [
      {
        "id": "ebook-pdf",
        "bookId": "field-notes",
        "title": "Field Notes",
        "format": "PDF",
        "kind": "ebook",
        "owner": "companion",
        "enabled": true,
        "url": "https://downloads.example.com/field-notes.pdf"
      }
    ]
  }
]
```

Use `contact` for campaigns that require contact proof. Set `owner` to `external` only for an externally managed delivery path. Register authorized hosts exactly. Keep the public routes same-origin with the form, and trust only your own reverse proxy to set the client's forwarding headers. See the [embedding guide](../landing-client/README.md) for HTML and endpoints.

Use the Ghost Admin download integration only for Ghost-page gates. Its key is distinct from the server-side Contacts connector key. The independently authenticated ebook aggregate export is available at `/_gathered-type/analytics/ebook-downloads` when configured. See [self-hosting](../docs/self-hosting.md#add-contacts-integrations).

Store backups and contact exports privately. For an existing installation, `python service.py --help` lists offline import, export, retention, and backup operations. Test imports on an isolated copy first.

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
