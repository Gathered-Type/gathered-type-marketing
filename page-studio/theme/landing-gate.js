/* Download gate for book landing pages. Any link to #unlock, #unlock-pdf or
   #unlock-audio opens a short form (email or phone). The contact service then
   returns the links held in the page's members-only call-to-action cards,
   which Ghost never sends to anonymous visitors. No credentials live here. */
(() => {
  const main = document.querySelector("[data-page-slug]");
  const triggers = () => [...document.querySelectorAll('a[href$="#unlock"], a[href*="#unlock-"]')];
  if (!main || !triggers().length) return;
  const slug = main.dataset.pageSlug;
  if (!/^[a-z0-9-]{1,63}$/.test(slug)) return;
  const endpoint = "/_gathered-type/public/downloads/" + slug;
  const saved = "gathered-type-unlocked:" + slug;
  const installationCopy = null;
  const legacyEnglish = main.lang === "en" && !document.documentElement.lang.startsWith("en");
  const copy = document.getElementById("lp-gate-copy")?.dataset;
  if (!copy && !installationCopy) return;
  const locale = installationCopy ? (main.lang === "en" ? "en" : "km") : (legacyEnglish ? "en" : copy.locale);
  const t = installationCopy ? installationCopy.downloads[locale] : legacyEnglish ? {
    title: "Get the free book",
    intro: "Enter your email or phone number to get the PDF and available audio.",
    name: "Name (optional)",
    contact: "Email or phone number",
    help: "For example, name@example.org or +1 202 555 0142",
    updates: "Send me news about new books",
    privacy: "We use these details to give you the book. We send updates only if you opt in.",
    submit: "Get the book",
    sending: "Sending…",
    ready: "Your book is ready",
    readyIntro: "You can download or listen now.",
    pdf: "Download PDF",
    audio: "Listen",
    link: "Open",
    close: "Close",
    invalid: "Enter a valid email address or phone number.",
    busy: "Too many attempts. Wait a moment and try again.",
    retry: "The request could not be sent. Try again.",
  } : copy;
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
  };
  // Never leave a request hanging if the contact service is slow or down.
  const timed = (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  let meta = null;
  const loadMeta = async () => {
    // Tokens are valid for 15 minutes; refresh after 10.
    if (meta && Date.now() - meta.at < 600000) return meta;
    const response = await timed(endpoint, { cache: "no-store" });
    if (!response.ok) throw Error(t.retry);
    meta = { ...(await response.json()), at: Date.now() };
    return meta;
  };
  const remembered = () => {
    try {
      const value = JSON.parse(localStorage.getItem(saved) || "null");
      return value && Date.now() - value.at < 30 * 864e5 ? value.items : null;
    } catch {
      return null;
    }
  };

  const dialog = el("dialog", installationCopy ? { className: "lp-gate" } : { className: "lp-gate", lang: locale, dir: legacyEnglish ? "ltr" : document.documentElement.dir });
  dialog.setAttribute("aria-labelledby", "lp-gate-title");
  const closeButton = el("button", { type: "button", className: "lp-gate-close", textContent: "×" });
  closeButton.setAttribute("aria-label", t.close);
  closeButton.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  const body = el("div", { className: "lp-gate-body" });
  dialog.append(closeButton, body);
  document.body.append(dialog);

  const showItems = (items, focusKind, container = body, prefix = "lp-gate") => {
    const list = el("ul", { className: "lp-gate-items" });
    let focus = null;
    for (const item of items) {
      const isFile = /\.(mp3|m4a|aac|ogg|oga|wav)(\?|#|$)/i.test(item.url);
      const row = el("li", { className: "lp-gate-item lp-gate-" + item.kind }, el("strong", { textContent: item.title }));
      if (item.kind === "audio" && isFile) {
        const player = el("audio", { controls: true, preload: "none", src: item.url });
        player.setAttribute("aria-label", item.title);
        row.append(player);
        focus ||= focusKind === "audio" && player;
      } else {
        const link = el("a", {
          className: "lp-gate-link",
          href: item.url,
          target: "_blank",
          rel: "noopener",
          textContent: item.label || t[item.kind] || t.link,
        });
        row.append(link);
        if (item.kind === focusKind) focus ||= link;
      }
      list.append(row);
    }
    container.replaceChildren(
      el("h2", { id: prefix + "-title", textContent: t.ready }),
      el("p", { className: "lp-gate-intro", textContent: t.readyIntro }),
      list,
    );
    (focus || list.querySelector("a, audio"))?.focus();
  };

  const showForm = (focusKind, container = body, prefix = "lp-gate") => {
    const status = el("p", { className: "lp-gate-status" });
    status.setAttribute("role", "alert");
    const field = (id, label, input, help) => {
      input.id = id;
      const wrap = el("div", { className: "lp-gate-field" }, el("label", { htmlFor: id, textContent: label }), input);
      if (help) {
        const hint = el("small", { id: id + "-help", textContent: help });
        input.setAttribute("aria-describedby", hint.id);
        wrap.append(hint);
      }
      return wrap;
    };
    const name = el("input", { type: "text", autocomplete: "name", maxLength: 191 });
    const contact = el("input", { type: "text", inputMode: "email", autocomplete: "email", required: true, maxLength: 191 });
    contact.setAttribute("autocapitalize", "off");
    contact.setAttribute("spellcheck", "false");
    const updates = el("input", { type: "checkbox", id: prefix + "-updates" });
    const trap = el("input", { type: "text", name: "website", tabIndex: -1, autocomplete: "off", className: "lp-gate-trap" });
    trap.setAttribute("aria-hidden", "true");
    const submit = el("button", { type: "submit", className: "lp-gate-submit", textContent: t.submit });
    const form = el(
      "form",
      { noValidate: true },
      field(prefix + "-contact", t.contact, contact, t.help),
      field(prefix + "-name", t.name, name),
      el("label", { className: "lp-gate-check", htmlFor: prefix + "-updates" }, updates, el("span", { textContent: t.updates })),
      trap,
      submit,
      status,
      el("p", { className: "lp-gate-privacy", textContent: t.privacy }),
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const value = contact.value.trim().replace(/[០-៩]/g, (d) => "០១២៣៤៥៦៧៨៩".indexOf(d));
      const isEmail = value.includes("@");
      const valid = isEmail ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) : /^\+?[0-9 ()\-.]{8,20}$/.test(value);
      if (!valid) {
        status.textContent = t.invalid;
        contact.setAttribute("aria-invalid", "true");
        contact.focus();
        return;
      }
      contact.removeAttribute("aria-invalid");
      submit.disabled = true;
      submit.textContent = t.sending;
      status.textContent = "";
      try {
        const { token } = await loadMeta();
        const response = await timed(endpoint + "/requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: name.value.trim(),
            email: isEmail ? value : "",
            phone: isEmail ? "" : value,
            wantsUpdates: updates.checked,
            website: trap.value,
            locale,
            token,
          }),
        });
        const data = await response.json();
        if (response.status === 400) throw Error(t.invalid);
        if (response.status === 429) throw Error(t.busy);
        if (!response.ok) throw Error(t.retry);
        try {
          localStorage.setItem(saved, JSON.stringify({ at: Date.now(), items: data.items }));
        } catch {}
        showItems(data.items, focusKind, container, prefix);
      } catch (error) {
        meta = null; // Any failure refreshes the form token.
        status.textContent = (installationCopy ? error.message : [t.invalid, t.busy].includes(error.message) && error.message) || t.retry;
        submit.disabled = false;
        submit.textContent = t.submit;
      }
    });
    if (container === body) {
      container.replaceChildren(
        el("h2", { id: prefix + "-title", textContent: t.title }),
        el("p", { className: "lp-gate-intro", textContent: t.intro }),
        form,
      );
      contact.focus();
    } else {
      container.replaceChildren(form);
    }
  };

  const inline = main.querySelector("[data-campaign-inline]");
  if (inline) {
    const container = el("div", { className: "lp-gate-inline" });
    showForm("pdf", container, "lp-inline-gate");
    inline.replaceWith(container);
  }

  document.addEventListener("click", (event) => {
    const link = event.target.closest?.("a");
    if (!link || !triggers().includes(link)) return;
    event.preventDefault();
    const kind = (link.hash.match(/#unlock-(pdf|audio)/) || [])[1];
    const items = remembered();
    dialog.showModal();
    if (items) showItems(items, kind);
    else showForm(kind);
  });
  // Warm the token once the page is idle, so the first submit is quick.
  (window.requestIdleCallback || ((f) => setTimeout(f, 1500)))(() => loadMeta().catch(() => {}));
})();
