(() => {
  "use strict";
  if (window.__gatheredTypeLandingPages) return;
  window.__gatheredTypeLandingPages = true;
  const privateStudio = false;
  const lookFormat = "svg";
  const landingDomain = globalThis.marketingBrand?.landingDomain || "publication.example";
  const landingBase = privateStudio ? "" : globalThis.marketingBrand?.landingBase;
  const landingURL = (slug) => landingBase ? `${landingBase}/${slug}/` : `https://${slug}.${landingDomain}/`;
  const prefix = "/ghost/gathered-type/landing/";
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = prefix + "editor.css";
  document.head.append(css);
  import(prefix + "dashboard.mjs").catch(() => {});
  const requestHeaders = {
    "Accept-Version": "v6.0",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
  };
  let dialog,
    lastEditorID = "",
    editorPage = null,
    editorLoad = null;
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      headers: { ...requestHeaders, ...options.headers },
    });
    let data;
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    if (!response.ok) {
      const problem = new Error(
        data.errors?.[0]?.message ||
          "The server could not be reached. Please try again.",
      );
      problem.status = response.status;
      throw problem;
    }
    return data;
  }
  function checkName(value) {
    if (!value) return "Choose an English name for this page.";
    if (
      value.length > 63 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) ||
      value.startsWith("xn--")
    )
      return "Use lowercase English letters, numbers and single hyphens (up to 63 characters).";
    return null;
  }
  const editorID = () =>
    location.hash.match(/#\/editor\/page\/([a-f0-9]{24})/)?.[1] || "";
  async function readPage(id) {
    const data = await api(
      `/ghost/api/admin/pages/${id}/?formats=lexical&include=tags`,
    );
    return data.pages[0];
  }
  const pageLinkCache = new Map();
  const pageLinkAttempted = new Set();
  let pageLinkLoading = false, pageLinkGeneration = 0;
  function pageVisit(page) {
    if (page.status === "published") {
      try {
        const campaign = page.canonical_url && new URL(page.canonical_url);
        if (campaign?.protocol === "https:" && campaign.hostname.endsWith("." + landingDomain) && /^[a-z0-9-]+$/.test(campaign.hostname.slice(0, -landingDomain.length - 1)) && campaign.pathname === "/" && !campaign.port)
          return { url: campaign.href, label: "View page" };
      } catch {}
      try {
        const url = new URL(page.url || `/${encodeURIComponent(page.slug)}/`, location.origin);
        if (["http:", "https:"].includes(url.protocol)) return { url: url.href, label: "View page" };
      } catch {}
    } else if (["draft", "scheduled"].includes(page.status) && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(page.uuid || "")) {
      return { url: `${location.origin}/p/${page.uuid}/`, label: "Preview" };
    }
    return null;
  }
  function addPageVisit(editorLink, page) {
    const row = editorLink.parentElement;
    const edit = row.querySelector('[data-testid="post-list-item-action"]');
    if (!edit || row.querySelector(".plp-page-visit")) return;
    const visit = pageVisit(page);
    if (!visit) return;
    const link = el("a", "plp-page-visit");
    link.href = visit.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = `${visit.label} (opens in a new tab)`;
    link.setAttribute("aria-label", `${visit.label}: ${page.title || "Untitled page"} (opens in a new tab)`);
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [name, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) icon.setAttribute(name, value);
    const path = document.createElementNS(icon.namespaceURI, "path");
    path.setAttribute("d", "M15 3h6v6M10 14 21 3M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5");
    icon.append(path);
    link.append(el("span", "", visit.label), icon);
    // Keep this a sibling of the editor links, including on touch devices.
    link.addEventListener("click", (event) => event.stopPropagation());
    row.classList.add("plp-page-list-row");
    edit.before(link);
  }
  function scanPageLinks() {
    if (!/^#\/pages\/?(?:\?|$)/.test(location.hash)) return;
    const links = [...document.querySelectorAll('[data-testid="pages-page"] [data-testid="post-list-item-link"]')];
    const missing = new Set();
    for (const link of links) {
      const id = link.getAttribute("href")?.match(/\/editor\/page\/([a-f0-9]{24})(?:[/?#]|$)/)?.[1];
      if (!id) continue;
      if (pageLinkCache.has(id)) addPageVisit(link, pageLinkCache.get(id));
      else if (!pageLinkAttempted.has(id) && missing.size < 100) missing.add(id);
    }
    if (!missing.size || pageLinkLoading) return;
    // Read only the small metadata needed for the visible rows, once per visit.
    const generation = pageLinkGeneration;
    pageLinkLoading = true;
    for (const id of missing) pageLinkAttempted.add(id);
    const filter = encodeURIComponent(`id:[${[...missing].join(",")}]`);
    api(`/ghost/api/admin/pages/?filter=${filter}&limit=${missing.size}&fields=id,title,slug,status,url,uuid,canonical_url`)
      .then((data) => {
        if (generation !== pageLinkGeneration) return;
        for (const page of data.pages || []) pageLinkCache.set(page.id, page);
      })
      .catch(() => {}) // Native viewing and editing remain available if the read fails.
      .finally(() => {
        if (generation !== pageLinkGeneration) return;
        pageLinkLoading = false;
        scanPageLinks();
      });
  }
  function availability(
    input,
    feedback,
    { id = () => "", onChange = () => {} } = {},
  ) {
    let timer,
      controller,
      sequence = 0;
    const run = () => {
      clearTimeout(timer);
      controller?.abort();
      const current = ++sequence;
      const value = input.value.trim();
      const invalid = checkName(value);
      onChange(false);
      feedback.dataset.state = invalid ? "error" : "pending";
      feedback.textContent = invalid || "Checking availability…";
      if (invalid) return;
      timer = setTimeout(async () => {
        controller = new AbortController();
        try {
          const data = await api(
            `${prefix}availability?name=${encodeURIComponent(value)}${id() ? `&id=${encodeURIComponent(id())}` : ""}`,
            { signal: controller.signal },
          );
          if (current !== sequence) return;
          feedback.dataset.state = data.available ? "success" : "error";
          feedback.textContent =
            data.message +
            (data.suggestion ? ` Try “${data.suggestion}”.` : "");
          onChange(data.available);
        } catch (error) {
          if (current !== sequence || error.name === "AbortError") return;
          feedback.dataset.state = "error";
          feedback.textContent =
            "Could not check availability. Please try again.";
          onChange(false);
        }
      }, 300);
    };
    input.addEventListener("input", run);
    input.addEventListener("plp-value-changed", run);
    run();
    return () => {
      clearTimeout(timer);
      controller?.abort();
      input.removeEventListener("input", run);
      input.removeEventListener("plp-value-changed", run);
    };
  }
  function message(text, state = "error") {
    const node = el("p", "plp-message", text);
    node.dataset.state = state;
    node.setAttribute("role", "status");
    return node;
  }
  function openEditor(id) {
    dialog?.close();
    location.hash = `/editor/page/${id}`;
  }
  // The guided new-book wizard loads only when someone opens it.
  function openWizard() {
    dialog?.close();
    if (window.gatheredTypeNewBook) return window.gatheredTypeNewBook();
    const script = document.createElement("script");
    script.src = prefix + "wizard.js";
    script.onload = () => window.gatheredTypeNewBook?.();
    document.head.append(script);
  }
  function showStudio() {
    if (dialog) {
      dialog.querySelector(".plp-tabs button").click();
      dialog.showModal();
      return;
    }
    dialog = el("dialog", "plp-studio");
    dialog.setAttribute("aria-labelledby", "plp-title");
    const head = el("header", "plp-studio-head");
    const heading = el("div");
    const titleHeading = el("h2", "", "Create a landing page");
    titleHeading.id = "plp-title";
    heading.append(
      titleHeading,
      el("p", "", "Choose a page type, then give it your own address."),
    );
    const close = el("button", "plp-close", "Close");
    close.type = "button";
    close.setAttribute("aria-label", "Close page creation");
    close.onclick = () => dialog.close();
    head.append(heading, close);
    const tabs = el("nav", "plp-tabs");
    tabs.setAttribute("aria-label", "Landing page tools");
    const body = el("div", "plp-studio-body");
    for (const [key, title] of [
      ["create", "Create a page"],
      ["pages", "Page addresses"],
      ["guide", "Editing guide"],
    ]) {
      const button = el("button", "", title);
      button.type = "button";
      button.onclick = () => {
        tabs
          .querySelectorAll("button")
          .forEach((b) => b.removeAttribute("aria-current"));
        button.setAttribute("aria-current", "page");
        render(key, body);
      };
      if (key === "create") button.setAttribute("aria-current", "page");
      tabs.append(button);
    }
    dialog.append(head, tabs, body);
    document.body.append(dialog);
    render("create", body);
    dialog.showModal();
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) {
        const b = dialog.getBoundingClientRect();
        if (
          event.clientX < b.left ||
          event.clientX > b.right ||
          event.clientY < b.top ||
          event.clientY > b.bottom
        )
          dialog.close();
      }
    });
  }
  async function render(kind, root) {
    root.replaceChildren();
    if (kind === "guide") {
      root.append(el("h3", "", "Build a page without HTML"));
      const steps = el("ol", "plp-guide");
      for (const [title, copy] of [
        [
          "Choose the address",
          "Choose Book, Campaign or Resource in Create a page. The book wizard guides you through each step. Campaign and resource pages start with a title and an available English subdomain. Khmer titles and content are welcome.",
        ],
        [
          "Edit the cards",
          "Click the hero, image, button or product card in the page editor. Change the text, cover, colours and destination in the card controls. Add a card with + or by typing /.",
        ],
        [
          "Reuse a section",
          "Select cards, choose the snippet icon and save a named snippet. Next time type / and the snippet name to insert it. You can also use an existing page as a starter from Page addresses.",
        ],
        [
          "Choose a layout",
          "In Page settings choose Book landing, Campaign landing or Resource landing under Template. The theme handles spacing, responsive layout and Khmer typography.",
        ],
        [
          "Preview, then publish",
          "Use Preview and Publish. Your subdomain goes live when the page is published. A draft reserves its name but is not public.",
        ],
        [
          "Change an address carefully",
          "Page settings → Page URL controls the subdomain name. The helper shows the full address and availability. Changing a published name changes its subdomain; update shared links.",
        ],
      ]) {
        const item = el("li");
        item.append(el("h4", "", title), el("p", "", copy));
        steps.append(item);
      }
      root.append(steps);
      const about = el("button", "plp-text-button", "About & version");
      about.type = "button";
      about.onclick = () => window.gatheredTypeAbout ? window.gatheredTypeAbout() : root.append(message("Reload this tab to load version information.", "pending"));
      root.append(about);
      return;
    }
    if (kind === "pages") return renderPages(root);
    return renderPageTypes(root);
  }
  function renderPageTypes(root) {
    root.replaceChildren();
    const intro = el("div", "plp-intro");
    intro.append(
      el("h3", "", "What would you like to create?"),
      el("p", "", "To edit a page you already made, open Pages in the sidebar."),
    );
    const choices = el("div", "plp-page-types");
    for (const [kind, title, description, action] of [
      ["book", "Book page", "Add a cover, reading formats and text with the step-by-step wizard.", "Open book wizard"],
      ["campaign", "Campaign page", "Share an announcement or campaign with a clear call to action.", "Set up campaign page"],
      ["resource", "Resource page", "Introduce a resource and give readers a link to open or download it.", "Set up resource page"],
    ]) {
      const choice = el("button", "plp-page-type");
      choice.type = "button";
      choice.dataset.pageType = kind;
      const image = el("img");
      image.src = `${prefix}looks/${kind}.svg`;
      image.alt = "";
      image.width = 640;
      image.height = 430;
      choice.append(image, el("strong", "", title), el("span", "plp-type-description", description), el("span", "plp-type-action", action));
      choice.onclick = kind === "book" ? openWizard : () => renderCreate(root, null, kind);
      choices.append(choice);
    }
    root.append(intro, choices);
  }
  async function renderCreate(root, source = null, kind = null) {
    root.replaceChildren();
    const back = el("button", "plp-text-button", "Choose another page type");
    back.type = "button";
    back.onclick = () => renderPageTypes(root);
    root.append(back);
    const intro = el("div", "plp-intro");
    intro.append(
      el(
        "h3",
        "",
        source
          ? "Use this page as a starter"
          : kind === "campaign" ? "Set up your campaign page" : "Set up your resource page",
      ),
      el(
        "p",
        "",
        source
          ? "This creates a separate draft. Review its content and all button destinations before publishing."
          : "Enter a title and an available English name. Then add your content in the visual editor.",
      ),
    );
    const form = el("form", "plp-form");
    form.noValidate = true;
    const titleID = "plp-page-title",
      nameID = "plp-name";
    const titleLabel = el("label", "", "Page title");
    titleLabel.htmlFor = titleID;
    const title = el("input", "plp-input");
    title.id = titleID;
    title.required = true;
    title.autofocus = true;
    title.maxLength = 255;
    title.placeholder = "Khmer or English";
    title.value = source?.title || "";
    const titleGroup = el("div", "plp-field");
    const titleError = message("Enter a title for your page.");
    titleError.id = "plp-title-error";
    titleError.hidden = true;
    titleGroup.append(titleLabel, title, titleError);
    title.addEventListener("input", () => {
      titleError.hidden = true;
      title.removeAttribute("aria-invalid");
      title.removeAttribute("aria-describedby");
    });
    const layout = el("fieldset", "plp-layouts");
    layout.append(el("legend", "", "Page layout"));
    const layouts = [
      [
        "custom-book-landing",
        "Book landing",
        "A cover-led introduction, editions and related books.",
      ],
      [
        "custom-campaign-landing",
        "Campaign landing",
        "A focused message, useful details and a clear call to action.",
      ],
      [
        "custom-resource-landing",
        "Resource landing",
        "A readable introduction with a prominent resource link.",
      ],
      [
        "custom-book-landing-tactile",
        "Book · Tactile look",
        "Warm paper, rounded cards and soft pill buttons for buy, PDF and audio.",
      ],
      [
        "custom-book-landing-editorial",
        "Book · Editorial look",
        "Crisp white, oversized Khmer title and sharp magazine-style cards.",
      ],
      [
        "custom-book-landing-night",
        "Book · Night look",
        "Dark, calm and audio-friendly, with a glow behind the cover.",
      ],
      [
        "custom-book-landing-showcase",
        "Book · Showcase look",
        "Big book mockups and a full-width section for each format, in the book's own colours.",
      ],
      [
        "custom-book-landing-spotlight",
        "Book · Spotlight look",
        "A centred launch page: big title, a book-tablet-phone mockup and three format cards.",
      ],
      [
        "custom-book-landing-bento",
        "Book · Bento look",
        "Rounded tiles of different sizes, each format shown with its own mockup.",
      ],
      [
        "custom-book-landing-split",
        "Book · Split look",
        "The book mockup stays in view on the left while the page scrolls on the right.",
      ],
      [
        "custom-book-landing-launch",
        "Book · Launch look",
        "A diagonal cover, dedicated edition bands, reader praise and questions.",
      ],
      [
        "custom-book-landing-author",
        "Book · Author look",
        "A formal byline, a portrait slot, and space for verified reader quotes.",
      ],
      [
        "custom-book-landing-storybook",
        "Book · Storybook look",
        "Alternating picture bands, playful shapes and room for bonus activities.",
      ],
    ];
    for (const [value, label, description] of layouts) {
      const option = el("div", "plp-layout");
      const key = value.replace("custom-book-landing-", "").replace(/^custom-(.*)-landing$/, "$1");
      const preview = el("button", "plp-layout-preview");
      preview.type = "button";
      preview.setAttribute("aria-label", `Preview ${label}`);
      preview.setAttribute("aria-haspopup", "dialog");
      const image = el("img");
      image.src = `${prefix}looks/${key}.${["book", "campaign", "resource"].includes(key) ? "svg" : lookFormat}`;
      image.alt = "";
      image.loading = "lazy";
      image.width = 640;
      image.height = 430;
      preview.append(image, el("span", "", "View preview"));
      preview.onclick = async () => {
        try {
          const { openLookPreview } = await import(prefix + "look-preview.mjs");
          await openLookPreview({ key, name: label, src: image.src });
        } catch {
          preview.lastChild.textContent = "Could not load. Try again";
        }
      };
      const choice = el("label", "plp-layout-choice");
      const radio = el("input");
      radio.type = "radio";
      radio.name = "layout";
      radio.value = value;
      radio.checked =
        value === (source?.custom_template || "custom-book-landing");
      const copy = el("span");
      copy.append(el("strong", "", label), el("span", "", description));
      choice.append(radio, copy);
      option.append(preview, choice);
      layout.append(option);
    }
    const nameLabel = el("label", "", "English subdomain");
    nameLabel.htmlFor = nameID;
    const name = el("input", "plp-input");
    name.id = nameID;
    name.required = true;
    name.maxLength = 63;
    name.placeholder = "e.g. new-book";
    name.autocomplete = "off";
    name.spellcheck = false;
    name.autocapitalize = "none";
    const domain = el("div", "plp-domain");
    domain.append(name, el("span", "", landingBase ? "/" : `.${landingDomain}`));
    const address = el("p", "plp-address", landingURL("your-name"));
    const feedback = message("Choose an English name for this page.");
    feedback.id = "plp-availability";
    name.setAttribute("aria-describedby", "plp-availability");
    name.addEventListener("input", () => {
      address.textContent = landingURL(name.value || "your-name");
    });
    const nameGroup = el("div", "plp-field");
    nameGroup.append(nameLabel, domain, address, feedback);
    const submit = el("button", "plp-primary", "Create draft");
    submit.type = "submit";
    submit.disabled = true;
    const actions = el("div", "plp-actions");
    actions.append(
      submit,
      el("p", "", "This saves a draft. Nothing is published or emailed."),
    );
    let free = false,
      busy = false;
    const stop = availability(name, feedback, {
      onChange: (value) => {
        free = value;
        submit.disabled = !free || busy;
      },
    });
    if (source) {
      form.append(titleGroup, nameGroup, layout, actions);
    } else {
      const template = el("input");
      template.type = "hidden";
      template.name = "layout";
      template.value = `custom-${kind}-landing`;
      form.append(titleGroup, nameGroup, template, actions);
    }
    root.append(intro, form);
    title.focus();
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy || !free) return;
      if (!title.value.trim()) {
        title.focus();
        title.setAttribute("aria-invalid", "true");
        title.setAttribute("aria-describedby", "plp-title-error");
        titleError.hidden = false;
        return;
      }
      title.removeAttribute("aria-invalid");
      busy = true;
      submit.disabled = true;
      submit.textContent = "Creating draft…";
      try {
        const template = new FormData(form).get("layout");
        const starters = source ? null : await api(prefix + "starters.json");
        const content = source || starters[template];
        const page = {
          title: title.value.trim(),
          slug: name.value.trim(),
          status: "draft",
          type: "page",
          visibility: "public",
          custom_template: template,
          show_title_and_feature_image: false,
          lexical: content?.lexical ?? JSON.stringify({ root: { type: "root", version: 1, format: "", indent: 0, direction: null, children: [] } }),
          custom_excerpt: source?.custom_excerpt || "",
          feature_image: source?.feature_image || null,
          feature_image_alt: source?.feature_image_alt || "",
          tags: ["#gathered-type-landing"],
        };
        if (!source) {
          const doc = JSON.parse(page.lexical);
          if (doc.root.children[0]?.type === "header")
            doc.root.children[0].header = title.value
              .trim()
              .replace(
                /[&<>"']/g,
                (char) =>
                  ({
                    "&": "&amp;",
                    "<": "&lt;",
                    ">": "&gt;",
                    '"': "&quot;",
                    "'": "&#39;",
                  })[char],
              );
          page.lexical = JSON.stringify(doc);
        }
        const [{ createSocialFields }, { variantForNewPage, variantTag }] = await Promise.all([
          import(prefix + "social-image.mjs"), import(prefix + "campaign-variants.mjs"),
        ]);
        const variant = await variantForNewPage(template, page.slug, api);
        if (variant) page.tags.push(variantTag(variant));
        Object.assign(page, await createSocialFields(page));
        const result = await api("/ghost/api/admin/pages/", {
          method: "POST",
          body: JSON.stringify({ pages: [page] }),
        });
        stop();
        openEditor(result.pages[0].id);
        dialog?.remove();
        dialog = null;
      } catch (error) {
        feedback.textContent = error.message;
        feedback.dataset.state = "error";
        busy = false;
        if (error.status === 409) free = false;
        submit.disabled = !free;
        submit.textContent = "Create draft";
      }
    });
  }
  async function renderPages(root) {
    root.append(
      el("h3", "", "Your landing page subdomains"),
      el(
        "p",
        "plp-description",
        "Drafts reserve their names. Published pages are live at the address shown.",
      ),
    );
    const status = message("Loading pages…", "pending");
    root.append(status);
    try {
      const data = await api(
        "/ghost/api/admin/pages/?limit=all&fields=id,slug,title,status,custom_template,updated_at&order=updated_at%20desc",
      );
      status.remove();
      if (!data.pages.length) {
        root.append(
          el("p", "", "No pages yet. Create your first landing page."),
        );
        return;
      }
      const list = el("ul", "plp-pages");
      for (const page of data.pages) {
        const row = el("li", "plp-page-row"),
          copy = el("div", "plp-page-copy");
        copy.append(
          el("h4", "", page.title),
          el("p", "plp-page-url", privateStudio ? `${page.slug}.${landingDomain}` : landingURL(page.slug)),
          el(
            "span",
            "plp-state",
            page.status === "published"
              ? "Live"
              : page.status === "scheduled"
                ? "Scheduled"
                : "Draft — name reserved",
          ),
        );
        const actions = el("div", "plp-row-actions");
        const edit = el("button", "plp-secondary", "Edit page");
        edit.type = "button";
        edit.onclick = () => openEditor(page.id);
        actions.append(edit);
        const social = el("button", "plp-secondary", "Social image");
        social.type = "button";
        social.onclick = async () => {
          social.disabled = true;
          try {
            const { openSocialImage } = await import(prefix + "social-image.mjs");
            await openSocialImage(await readPage(page.id), api);
          } catch (error) {
            root.prepend(message(error.message));
          } finally { social.disabled = false; }
        };
        actions.append(social);
        if (page.status === "published" && !checkName(page.slug)) {
          const visit = el("a", "plp-secondary", "View page");
          visit.href = landingURL(page.slug);
          visit.target = "_blank";
          visit.rel = "noopener";
          actions.append(visit);
        }
        const duplicate = el("button", "plp-text-button", "Use as a starter");
        duplicate.type = "button";
        duplicate.onclick = async () => {
          duplicate.disabled = true;
          duplicate.textContent = "Loading…";
          try {
            const source = await readPage(page.id);
            await renderCreate(root, source);
          } catch (error) {
            root.prepend(message(error.message));
            duplicate.disabled = false;
            duplicate.textContent = "Use as a starter";
          }
        };
        actions.append(duplicate);
        row.append(copy, actions);
        list.append(row);
      }
      root.append(list);
    } catch (error) {
      status.textContent = error.message;
      status.dataset.state = "error";
    }
  }
  function bindSettings(id) {
    const candidates = [...document.querySelectorAll("input")];
    const input = candidates.find(
      (node) =>
        node.id === "url" ||
        node.name === "slug" ||
        node.dataset.testid === "settings-slug-input" ||
        node.hasAttribute("data-test-slug-input") ||
        node.hasAttribute("data-test-url-input") ||
        (node.id &&
          [
            ...document.querySelectorAll(`label[for="${CSS.escape(node.id)}"]`),
          ].some((label) =>
            /Page URL|Post URL|URL slug/i.test(label.textContent),
          )),
    );
    if (!input) return;
    if (input.dataset.plpBound) {
      if (input.dataset.plpValue !== input.value) {
        input.dataset.plpValue = input.value;
        input.dispatchEvent(new Event("plp-value-changed"));
      }
      return;
    }
    input.dataset.plpBound = "true";
    input.dataset.plpValue = input.value;
    input.maxLength = 63;
    const help = el("div", "plp-settings-help");
    help.append(el("strong", "", "Campaign subdomain"));
    const address = el("p", "plp-address"),
      feedback = message("Checking availability…", "pending");
    feedback.id = `plp-address-feedback-${id}`;
    input.setAttribute("aria-describedby", [input.getAttribute("aria-describedby"), feedback.id].filter(Boolean).join(" "));
    const update = () => {
      input.dataset.plpValue = input.value;
      address.textContent = landingURL(input.value || "your-name");
      const badge = document.getElementById("plp-editor-address");
      if (badge)
        badge.textContent = privateStudio ? `Subdomain: ${input.value || "choose a name"}.${landingDomain}`
          : `Page address: ${landingURL(input.value || "your-name")}`;
    };
    update();
    input.addEventListener("input", update);
    input.addEventListener("plp-value-changed", update);
    help.append(
      address,
      el(
        "p",
        "",
        "This Page URL is also your subdomain. Use an English name; the page title and content can be Khmer.",
      ),
      feedback,
    );
    const label = [...document.querySelectorAll("label")].find(
      (node) => node.htmlFor === input.id,
    );
    const group =
      input.closest(".form-group") ||
      (label?.parentElement.contains(input)
        ? label.parentElement
        : input.parentElement.parentElement);
    group.append(help);
    availability(input, feedback, { id: () => id });
  }
  function closePhoneSidebar() {
    const trigger = document.querySelector('button[data-sidebar="trigger"]');
    if (innerWidth < 768 && trigger) {
      trigger.click();
      return true;
    }
    return false;
  }
  function pageViews(pagesLink) {
    const item = pagesLink?.closest("li");
    if (!item) return;
    let group = document.getElementById("plp-page-views");
    if (!group) {
      group = el("li", "plp-nav-views");
      group.id = "plp-page-views";
      const list = el("ul", "plp-page-views");
      list.setAttribute("aria-label", "Page views");
      for (const [type, label] of [["draft", "Drafts"], ["published", "Published"]]) {
        const row = el("li", "plp-page-view-item");
        const link = el("a", "plp-nav-button plp-page-view", label);
        link.href = `#/pages?type=${type}`;
        link.dataset.pageView = type;
        link.onclick = (event) => {
          if (innerWidth < 768 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0) {
            event.preventDefault();
            closePhoneSidebar();
            location.hash = link.getAttribute("href");
          }
        };
        row.append(link);
        list.append(row);
      }
      group.append(list);
      item.after(group);
    }
    const [path, query = ""] = location.hash.slice(1).split("?");
    const type = /^\/pages\/?$/.test(path) ? new URLSearchParams(query).get("type") : null;
    pagesLink.classList.toggle("plp-pages-filtered", ["draft", "published"].includes(type));
    for (const link of group.querySelectorAll("[data-page-view]")) {
      if (link.dataset.pageView === type) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }
  async function scan() {
    scanPageLinks();
    const pagesLink = document.querySelector(
      'a[href="#/pages/"], a[href="#/pages"], a[href$="/ghost/#/pages/"], a[href$="/ghost/#/pages"], a[href$="/admin/#/pages/"], a[href$="/admin/#/pages"]',
    );
    pageViews(pagesLink);
    if (
      pagesLink?.closest("li") &&
      !document.getElementById("plp-open-studio")
    ) {
      const button = el("button", "plp-nav-button", "Create a landing page");
      button.id = "plp-open-studio";
      button.type = "button";
      button.onclick = () => {
        if (closePhoneSidebar()) {
          requestAnimationFrame(showStudio);
        } else showStudio();
      };
      const item = pagesLink.closest("li");
      if (item) {
        const row = el("li", "plp-nav-item");
        row.append(button);
        (document.getElementById("plp-page-views") || item).after(row);
      } else pagesLink.after(button);
    }
    const id = editorID();
    if (!id) {
      lastEditorID = "";
      editorPage = null;
      document.getElementById("plp-editor-address")?.remove();
      return;
    }
    if (id !== lastEditorID && !editorLoad) {
      lastEditorID = id;
      editorLoad = readPage(id)
        .then((page) => {
          if (editorID() === id) editorPage = page;
        })
        .catch(() => {
          lastEditorID = "";
        })
        .finally(() => {
          editorLoad = null;
          setTimeout(scan, 0);
        });
    }
    if (editorPage?.id !== id) return;
    bindSettings(id);
    const header =
      document.querySelector(".gh-editor-header") ||
      pagesLink?.closest(".screen-exit-chrome-top");
    if (header && !document.getElementById("plp-editor-address")) {
      const button = el(
        "button",
        "plp-editor-address",
        privateStudio ? `Subdomain: ${editorPage.slug}.${landingDomain}` : `Page address: ${landingURL(editorPage.slug)}`,
      );
      button.id = "plp-editor-address";
      button.type = "button";
      button.onclick = () => {
        if (
          !document.querySelector(
            '[data-testid="settings-slug-input"],input#url,input[name=slug]',
          )
        ) {
          const trigger = document.querySelector(
            '[data-test-psm-trigger], .settings-menu-toggle,button[aria-label="Settings"]',
          );
          trigger?.click();
        }
        setTimeout(() => {
          bindSettings(id);
          document
            .querySelector(
              '[data-testid="settings-slug-input"],input#url, input[name=slug], [data-test-slug-input], [data-test-url-input]',
            )
            ?.focus();
        }, 200);
      };
      header.append(button);
    }
  }
  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        scan();
      });
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["value"],
  });
  window.addEventListener("hashchange", () => {
    pageLinkGeneration++;
    pageLinkCache.clear();
    pageLinkAttempted.clear();
    pageLinkLoading = false;
    document.querySelectorAll(".plp-page-visit").forEach((link) => link.remove());
    lastEditorID = "";
    editorPage = null;
    scan();
  });
  scan();
})();
