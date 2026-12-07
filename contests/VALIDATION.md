# Contact validation

The service validates and normalizes submitted emails and phone numbers before persistence. International numbers include a leading plus and country code. Email and phone-only submissions are supported where the form permits them.

Forms validate the current consent version and the submitted form token. Public campaign mutations enforce origin and trusted proxy checks. Turnstile is optional and uses a site key and secret configured together.
