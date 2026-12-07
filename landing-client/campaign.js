/* Static campaign client. Copy to the site and load as a same-origin script. */
(() => {
  const installed = null;
  const copy = {
    en: {
      loading: 'Loading…',
      retryConfig: 'Retry loading downloads',
      sending: 'Submitting…',
      preparing: 'Preparing your download…',
      saved: 'Your details were saved.',
      unlocked: 'Your download is ready. Choose a format below.',
      confirmation: (brand) => `Check your inbox for a ${brand} confirmation link. If the link signs you in, choose the newsletter in your account’s email preferences. If no email arrives, try again in 15 minutes.`,
      contact: (brand) => `Your message was saved for the ${brand} team.`,
      gate: 'Enter an email address or phone number to unlock the download.',
      invalid: 'Check the form fields and try again.',
      nameRequired: 'Enter your name when signing up with only a phone number.',
      phone: 'Enter a complete phone number starting with + and the country code.',
      challenge: 'Complete the verification and try again.',
      wait: (seconds) => `Wait ${seconds} ${seconds === 1 ? 'second' : 'seconds'}, then try again.`,
      retry: 'This action could not be completed. Please try again.',
      consent: 'The signup wording has changed. Reload the page before signing up.',
    },
    es: {
      loading: 'Cargando…',
      retryConfig: 'Volver a cargar las descargas',
      sending: 'Enviando…',
      preparing: 'Preparando tu descarga…',
      saved: 'Hemos guardado tus datos.',
      unlocked: 'Tu descarga está lista. Elige un formato.',
      confirmation: (brand) => `Busca en tu correo el enlace de confirmación de ${brand}. Si el enlace abre tu cuenta, elige el boletín en tus preferencias de correo. Si no recibes el correo, inténtalo de nuevo en 15 minutos.`,
      contact: (brand) => `Hemos guardado tu mensaje para el equipo de ${brand}.`,
      gate: 'Escribe tu correo electrónico o teléfono para acceder a la descarga.',
      invalid: 'Revisa los campos del formulario y vuelve a intentarlo.',
      nameRequired: 'Escribe tu nombre si solo usas el teléfono para inscribirte.',
      phone: 'Escribe un número completo que empiece por + y el código de país.',
      challenge: 'Completa la verificación y vuelve a intentarlo.',
      wait: (seconds) => `Espera ${new Intl.NumberFormat('es').format(seconds)} ${seconds === 1 ? 'segundo' : 'segundos'} y vuelve a intentarlo.`,
      retry: 'No se pudo completar la acción. Vuelve a intentarlo.',
      consent: 'El texto de inscripción cambió. Recarga la página antes de inscribirte.',
    },
    km: {
      loading: 'កំពុងផ្ទុក…',
      retryConfig: 'សាកល្បងផ្ទុកការទាញយកឡើងវិញ',
      sending: 'កំពុងផ្ញើ…',
      preparing: 'កំពុងរៀបចំឯកសារសម្រាប់ទាញយក…',
      saved: 'ព័ត៌មានរបស់អ្នកត្រូវបានរក្សាទុក។',
      unlocked: 'ឯកសាររួចរាល់ហើយ។ សូមជ្រើសរើសទម្រង់ខាងក្រោម។',
      confirmation: (brand) => `សូមពិនិត្យអ៊ីមែលរបស់អ្នករកតំណបញ្ជាក់ពី${brand}។ បើតំណនោះនាំអ្នកចូលគណនី សូមជ្រើសរើសព្រឹត្តិបត្រក្នុងការកំណត់អ៊ីមែលរបស់គណនីអ្នក។ បើមិនបានទទួលអ៊ីមែល សូមសាកល្បងម្ដងទៀតក្រោយ ១៥ នាទី។`,
      contact: (brand) => `សាររបស់អ្នកត្រូវបានរក្សាទុកសម្រាប់ក្រុមការងារ${brand}។`,
      gate: 'បញ្ចូលអ៊ីមែល ឬលេខទូរស័ព្ទដើម្បីបើកការទាញយក។',
      invalid: 'សូមពិនិត្យព័ត៌មានក្នុងទម្រង់ រួចសាកល្បងម្ដងទៀត។',
      nameRequired: 'សូមបញ្ចូលឈ្មោះរបស់អ្នក ពេលចុះឈ្មោះដោយប្រើតែលេខទូរស័ព្ទ។',
      phone: 'សូមបញ្ចូលលេខទូរស័ព្ទពេញលេញ ដោយចាប់ផ្ដើមពីសញ្ញា + និងលេខកូដប្រទេស។',
      challenge: 'សូមបំពេញការផ្ទៀងផ្ទាត់ រួចសាកល្បងម្ដងទៀត។',
      wait: (seconds) => `សូមរង់ចាំ ${seconds} វិនាទី រួចសាកល្បងម្ដងទៀត។`,
      retry: 'មិនអាចបញ្ចប់សកម្មភាពនេះបានទេ។ សូមសាកល្បងម្ដងទៀត។',
      consent: 'លក្ខខណ្ឌយល់ព្រមបានផ្លាស់ប្ដូរ។ សូមផ្ទុកទំព័រឡើងវិញមុនពេលចុះឈ្មោះ។',
    },
  };

  class Feedback extends Error {
    constructor(message, code) {
      super(message);
      this.code = code;
    }
  }

  let turnstileScript;
  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (!turnstileScript) {
      turnstileScript = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        const fail = () => {
          clearTimeout(timeout);
          script.remove();
          reject(new Feedback(copy.en.challenge, 'challenge'));
        };
        const timeout = setTimeout(fail, 12000);
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.addEventListener('error', fail, { once: true });
        script.addEventListener('load', () => {
          if (!window.turnstile) return fail();
          window.turnstile.ready(() => {
            clearTimeout(timeout);
            resolve(window.turnstile);
          });
        }, { once: true });
        document.head.append(script);
      }).catch((error) => {
        turnstileScript = null;
        throw error;
      });
    }
    return turnstileScript;
  }

  async function challenge(container, sitekey, action, locale) {
    if (!sitekey) return undefined;
    const api = await loadTurnstile();
    const widget = document.createElement('div');
    container.append(widget);
    let id;
    let timeout;
    try {
      return await new Promise((resolve, reject) => {
        const fail = () => reject(new Feedback(copy.en.challenge, 'challenge'));
        timeout = setTimeout(fail, 120000);
        id = api.render(widget, {
          sitekey, action, language: locale === 'en' || locale === 'es' ? locale : 'auto',
          execution: 'execute', appearance: 'interaction-only', 'response-field': false,
          callback: resolve, 'error-callback': fail, 'expired-callback': fail, 'timeout-callback': fail,
        });
        api.execute(id);
      });
    } finally {
      clearTimeout(timeout);
      if (id) api.remove(id);
      widget.remove();
    }
  }

  for (const root of document.querySelectorAll('[data-gathered-type-campaign]')) {
    const site = root.dataset.gatheredTypeCampaign;
    if (!/^[a-z0-9-]{1,63}$/.test(site)) continue;
    const endpoint = `/_gathered-type/public/campaigns/${site}`;
    const requested = root.dataset.locale || installed?.locale || 'en';
    const locale = installed ? (requested === 'en' ? 'en' : installed.locale) :
      (/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(requested) ? requested : 'en');
    const language = locale.split('-')[0];
    const messages = Object.hasOwn(copy, locale) ? copy[locale] : Object.hasOwn(copy, language) ? copy[language] : copy.en;
    const brand = installed ? (locale === 'en' ? installed.name : installed.readerName) : root.dataset.brandName?.trim() || 'Gathered Type';
    if (!installed) root.lang = locale;
    if (!installed && !root.hasAttribute('dir')) {
      try {
        const intl = new Intl.Locale(locale);
        root.dir = intl.getTextInfo?.().direction || intl.textInfo?.direction || 'auto';
      } catch { root.dir = 'auto'; }
    }
    const t = {...messages, confirmation: messages.confirmation(brand), contact: messages.contact(brand)};
    const fallbackStatus = root.querySelector('[data-campaign-status]');
    const signup = root.querySelector('[data-campaign-signup]');
    const downloads = root.querySelector('[data-campaign-downloads]');
    const buttons = [...root.querySelectorAll('button[data-download-asset]')];
    const statusFor = (area) => area?.querySelector('[data-form-status]') ?? fallbackStatus;
    const say = (status, message) => { if (status) status.textContent = message; };
    const cooldown = new Map();
    const attemptStorage = `gathered-type-campaign:${site}:`;
    const pageTokens = new Map();
    let meta;
    let fetchedAt;
    let loading;
    let preparing = false;

    function remember(key, token) {
      pageTokens.set(key, token);
      try {
        sessionStorage.setItem(attemptStorage + key, token);
      } catch {
        // The server's intent cookie can recover a nonce when storage is unavailable.
      }
    }

    function remembered(key) {
      let token = pageTokens.get(key);
      try {
        token = sessionStorage.getItem(attemptStorage + key) ?? token;
      } catch {
        // Keep the token in the current page when storage is unavailable.
      }
      return token && Number(token.split('.')[0]) * 1000 > Date.now() ? token : undefined;
    }

    async function json(url, options, scope) {
      const response = await fetch(url, { ...options, cache: 'no-store', signal: AbortSignal.timeout(12000) });
      const data = await response.json().catch(() => ({}));
      if (response.ok) return data;
      if (response.status === 429) {
        const seconds = Number.parseInt(response.headers.get('Retry-After'), 10) || 60;
        cooldown.set(scope, Date.now() + seconds * 1000);
        throw new Feedback(t.wait(seconds));
      }
      if (data.code === 'form_token') fetchedAt = 0;
      if (data.code === 'turnstile') throw new Feedback(t.challenge);
      if (data.code === 'consent_version') throw new Feedback(t.consent);
      if (data.code === 'phone') throw new Feedback(t.phone);
      if (data.code === 'name_required') throw new Feedback(t.nameRequired, 'name_required');
      if (data.code === 'request_id') throw new Feedback(t.retry, 'request_id');
      throw new Feedback(response.status === 400 ? t.invalid : t.retry);
    }

    function checkCooldown(scope) {
      const seconds = Math.ceil(((cooldown.get(scope) || 0) - Date.now()) / 1000);
      if (seconds > 0) throw new Feedback(t.wait(seconds));
    }

    function allowDownloads() {
      for (const button of buttons) {
        const available = meta.assets.some((asset) => asset.id === button.dataset.downloadAsset);
        button.hidden = !available;
        button.disabled = !available;
      }
    }

    function config() {
      if (meta && Date.now() - fetchedAt < 600000) return Promise.resolve(meta);
      if (!loading) {
        loading = json(endpoint, {}, 'config').then((data) => {
          if (!data.locales?.includes(locale) || !Array.isArray(data.assets) || !data.formToken) throw new Feedback(t.retry);
          meta = data;
          fetchedAt = Date.now();
          allowDownloads();
          return meta;
        }).finally(() => { loading = null; });
      }
      return loading;
    }

    function message(error) {
      if (error.code === 'challenge') return t.challenge;
      return error instanceof Feedback ? error.message : t.retry;
    }

    function bindForm(form, action) {
      if (!form) return;
      const status = statusFor(form);
      let syncName;
      if (action === 'signup') {
        const name = form.querySelector('input[name="name"]');
        const email = form.querySelector('input[name="email"]');
        const phone = form.querySelector('input[name="phone"]');
        const hint = form.querySelector('[data-campaign-name-message]');
        const announcement = hint?.querySelector('[role="status"]');
        if (hint) hint.dataset.campaignNameMessage = t.nameRequired;
        syncName = (submit = false) => {
          const required = !email?.value.trim() && Boolean(phone?.value.trim());
          const missing = required && !name?.value.trim();
          if (name) {
            name.required = required;
            name.setCustomValidity(missing ? t.nameRequired : '');
          }
          const text = missing ? t.nameRequired : '';
          if (announcement && announcement.textContent !== text) say(announcement, text);
          if (!announcement && (submit || status?.textContent === t.nameRequired)) say(status, text);
          if (submit && missing) name?.focus();
          return missing;
        };
        for (const field of [name, email, phone]) {
          field?.addEventListener('input', () => syncName());
          field?.addEventListener('change', () => syncName());
        }
        name?.addEventListener('invalid', () => syncName(true));
        form.addEventListener('reset', () => queueMicrotask(syncName));
        window.addEventListener('pageshow', () => syncName());
        syncName();
      }
      if (!installed) form.addEventListener('invalid', (event) => {
        if (!event.target.validity.customError) say(status, t.invalid);
      }, true);
      let pending;
      let busy = false;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        if (syncName?.(true)) return;
        const submit = event.submitter ?? form.querySelector('[type="submit"]');
        busy = true;
        if (submit) submit.disabled = true;
        say(status, t.sending);
        try {
          checkCooldown(action);
          const settings = await config();
          const inputs = new FormData(form);
          const value = (key) => String(inputs.get(key) ?? '');
          const data = { name: value('name'), email: value('email'), phone: value('phone'), locale, website: value('website') };
          if (action === 'signup') {
            if (root.dataset.consentVersion !== settings.consentVersion) throw new Feedback(t.consent);
            if (form.querySelector('input[data-campaign-organization][name="organization"]') && inputs.has('organization')) {
              data.organization = value('organization');
            }
            Object.assign(data, {
              emailOptIn: inputs.has('emailOptIn'), phoneOptIn: inputs.has('phoneOptIn'),
              consentVersion: settings.consentVersion,
            });
          } else {
            data.message = value('message');
          }
          const payload = JSON.stringify(data);
          if (pending?.payload !== payload) pending = { payload, requestId: crypto.randomUUID() };
          const turnstile = await challenge(form.querySelector('[data-turnstile]') ?? form, settings.turnstileSiteKey, action, locale);
          const result = await json(`${endpoint}/${action === 'signup' ? 'signups' : 'contact'}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...data, requestId: pending.requestId, formToken: settings.formToken, turnstile }),
          }, action);
          if (result.ok !== true) throw new Feedback(t.retry);
          pending = null;
          form.reset();
          if (action === 'contact') {
            say(status, t.contact);
          } else {
            if (result.proof) remember('proof', result.proof);
            const done = result.proof && settings.assets.length ? t.unlocked : t.saved;
            say(status, [done, result.email === 'confirmation_pending' && t.confirmation].filter(Boolean).join(' '));
          }
        } catch (error) {
          if (error.code === 'request_id') pending = null;
          say(status, message(error));
        } finally {
          busy = false;
          if (submit) submit.disabled = false;
        }
      });
    }

    bindForm(signup, 'signup');
    bindForm(root.querySelector('[data-campaign-contact]'), 'contact');
    for (const button of buttons) {
      button.addEventListener('click', async () => {
        if (preparing) return;
        const status = statusFor(downloads);
        const asset = button.dataset.downloadAsset;
        preparing = true;
        button.disabled = true;
        try {
          checkCooldown('download');
          const settings = await config();
          if (!settings.assets.some((item) => item.id === asset)) throw new Feedback(t.retry);
          const proof = remembered('proof');
          if (settings.gate === 'contact' && !proof) {
            say(status, t.gate);
            signup?.querySelector('input[name="email"], input[name="phone"]')?.focus();
            return;
          }
          say(status, t.preparing);
          const turnstile = await challenge(downloads?.querySelector('[data-turnstile]') ?? root, settings.turnstileSiteKey, 'download', locale);
          const url = `${endpoint}/downloads/${asset}`;
          const attempt = `download:${asset}`;
          let nonce = remembered(attempt);
          if (!nonce) ({ nonce } = await json(`${url}/intent`, {}, 'download'));
          if (!nonce) throw new Feedback(t.retry);
          remember(attempt, nonce);
          const form = document.createElement('form');
          form.method = 'POST';
          form.action = url;
          form.hidden = true;
          const fields = { nonce, locale, website: '', ...(proof && { proof }), ...(turnstile && { turnstile }) };
          for (const [name, value] of Object.entries(fields)) {
            const input = document.createElement('input');
            Object.assign(input, { type: 'hidden', name, value });
            form.append(input);
          }
          root.append(form);
          form.submit();
          setTimeout(() => form.remove(), 1000);
          say(status, '');
        } catch (error) {
          say(status, message(error));
        } finally {
          preparing = false;
          button.disabled = button.hidden;
        }
      });
    }

    const retryConfig = document.createElement('button');
    retryConfig.type = 'button';
    retryConfig.hidden = true;
    retryConfig.textContent = t.retryConfig;
    if (fallbackStatus) fallbackStatus.after(retryConfig);
    else root.append(retryConfig);

    async function loadConfig() {
      retryConfig.disabled = true;
      say(fallbackStatus, t.loading);
      try {
        checkCooldown('config');
        await config();
        retryConfig.hidden = true;
        say(fallbackStatus, '');
      } catch (error) {
        retryConfig.hidden = false;
        say(fallbackStatus, message(error));
      } finally {
        retryConfig.disabled = false;
      }
    }

    retryConfig.addEventListener('click', loadConfig);
    loadConfig();
  }
})();
