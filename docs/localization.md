# Add a language

Studio's staff language, the language of a signup form, and the Ghost® publication language are independent settings. Changing a language pack leaves saved pages, newsletters, links, rules, and consent copy as authored.

## Studio staff interface

Open **Home** in Studio and choose **Studio language** below the task shortcuts. English is the default and Spanish is included. Studio stores the choice per browser and site. Missing messages fall back to English.

To add a language, copy [the Spanish message pack](../page-studio/public/studio-es.mjs), preserve the English keys, and translate the values. Keep placeholders such as `{title}` and `{zone}` intact. Register the language code, native name, and module in [studio-language.mjs](../page-studio/public/studio-language.mjs). Add the module to the static-file allowlist in [server.mjs](../page-studio/server.mjs).

The selector covers Studio Home, draft navigation, signup management and settings, and handoff banners. Ghost's own admin interface, most wizard prompts, and server-supplied errors have their own strings.

## Forms and website campaigns

Select **Form language** when creating an event or contest, or use **Edit signup details** later. The public form and its Studio preview use that setting. Dates and times use the event's saved time zone and form locale. Browser validation messages follow the browser language.

Copy [the English Contacts pack](../contests/locales/en.json) to `contests/locales/<tag>.json`. Use a consistent language tag such as `pt-BR`. Translate the language name and each `form`, `book`, and `download` message, preserve placeholders, and set `direction` to `ltr` or `rtl`. Contacts validates the keys and placeholders at startup and serves the packs at `/_gathered-type/form-languages.json`. Rebuild Contacts and verify the language in the picker.

For standalone campaigns, add the language to `copy` in [campaign.js](../landing-client/campaign.js). Set the HTML document's `lang` and `dir`, set the campaign root's `data-locale`, and allow the exact tag in your campaign registry. Translate the visible form and approved consent text in the page and update the registry's `consentVersion` when the approved text changes. Client feedback falls back from an exact tag to its base language and then English. The server records the exact configured form locale. Ghost's language label uses the base language.

## Ghost and the landing theme

Set the **Publication language** in Ghost Admin. Copy [the English theme pack](../page-studio/theme/locales/en.json) to `page-studio/theme/locales/<tag>.json`. Translate values and preserve the keys and placeholders. Set the value of `ltr` to `ltr` or `rtl`. Set the value of the `en` key to the corresponding Contacts pack tag for the book download form. The theme build overlays your keys on any locale already bundled in Source. Build and upload the ZIP using the [installation steps](../README.md#install-the-landing-theme). [Ghost theme translation](https://docs.ghost.org/themes/helpers/utility/translate)

The book wizard reads Ghost's publication language. Khmer publications can use the Khmer layout presets and optional Khmer AI drafting. Other locales use the Showcase layout, manual entry, and the localized reader labels from Contacts. The wizard uses the base locale or English when a matching Contacts pack is missing. Ghost saves the resulting native cards as editable content.

Ghost's native Portal, search, comments, and transactional mail use Ghost's upstream locale support. Confirmation email follows the Ghost publication language even when a campaign form uses another language. [Ghost translation scope](https://docs.ghost.org/faq/translation)

Run `pnpm test` and `pnpm run test:studio` after changing a pack. Preview the theme on a disposable installation with Mailpit. Check headings, form errors, right-to-left alignment if applicable, consent, and the resulting signup email at desktop and mobile widths.

Ghost is a trademark of Ghost Foundation - <https://ghost.org>
