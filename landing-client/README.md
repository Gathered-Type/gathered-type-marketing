# Website campaign client

Serve `campaign.js` and your CSS from your site. The script uses the same-origin Contacts API. Route `/_gathered-type/public/campaigns/` to your Marketing nginx proxy, preserving the path, method, body, origin, and cookies. Allow only the campaign hosts you registered in Contacts. See [Contacts setup](../contests/README.md#configure-a-website-campaign).

```html
<div data-gathered-type-campaign="field-notes" data-locale="en"
     data-brand-name="Orchard Publishing">
  <div data-campaign-status aria-live="polite"></div>
  <button type="button" data-download-asset="ebook-pdf">Get the PDF</button>
</div>
<script type="module" src="/campaign.js"></script>
```

Use the site slug as the `data-gathered-type-campaign` value. See the selectors in `campaign.js` when connecting your existing signup and contact forms. The client requests campaign config and current form tokens from `GET /_gathered-type/public/campaigns/<site>`. It submits signups to `/signups`, messages to `/contact`, and obtains an intent before submitting the download form to `/downloads/<asset>`. A contact-gated campaign requires proof from a successful signup before redemption.
