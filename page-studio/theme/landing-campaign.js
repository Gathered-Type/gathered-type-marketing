(() => {
  const installationCopy = null;
  const main = document.querySelector(".lp-look-campaign");
  const content = main?.querySelector(".lp-content");
  if (!content) return;
  const story = main.classList.contains("lp-look-storybook");
  const english = main.lang === "en";
  const text = (km, en) => english ? en : km;
  if (english) {
    document.documentElement.lang = "en";
    const translations = [
      [".lp-skip", "Skip to content"],
      [".lp-navigation nav a:first-child", "Articles"],
      [".lp-navigation nav a:last-child", "Bookshop"],
      [".lp-footer-inner p", installationCopy?.englishCampaignFooter || "Resources to read, learn, and share."],
      [".lp-footer-shop", installationCopy?.englishShopLink || "Find books in the shop"],
    ];
    for (const [selector, translation] of translations) {
      const link = document.querySelector(selector);
      if (link) link.textContent = translation;
    }
  }
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const preview = /^\/p\/[^/]+\/?$/.test(location.pathname) || window.self !== window.top;
  const motion = () => !reduced.matches && !preview;
  if (preview) main.setAttribute("data-campaign-preview", "");
  const make = (tag, className, value = "") => Object.assign(document.createElement(tag), { className, textContent: value });

  const headers = [...content.querySelectorAll(":scope > .kg-header-card.kg-v2")];
  const hero = headers.shift();
  const headerAction = ".kg-header-card-button";
  const heroText = hero?.querySelector(".kg-header-card-text");
  const primary = heroText?.querySelector(headerAction);
  const secondary = heroText?.querySelector('.kg-header-card-subheading > a:last-child');
  if (primary && secondary) {
    const row = make("div", "lp-campaign-actions");
    secondary.classList.add("lp-campaign-secondary");
    primary.before(row);
    if (main.classList.contains("lp-look-author")) row.append(secondary, primary);
    else row.append(primary, secondary);
  }

  const videoURL = (link) => {
    const url = new URL(link.href);
    const host = url.hostname;
    const youtube = ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(host);
    const id = host === "youtu.be" ? url.pathname.slice(1) : youtube ? url.searchParams.get("v") : null;
    if (/^[\w-]{11}$/.test(id || "")) return "https://www.youtube-nocookie.com/embed/" + id + "?autoplay=1";
    const playlist = youtube && url.searchParams.get("list");
    return /^[\w-]{13,64}$/.test(playlist || "") ? "https://www.youtube-nocookie.com/embed/videoseries?list=" + playlist + "&autoplay=1" : "";
  };
  const links = [];
  const formatIds = { "#unlock-audio": "campaign-listen", "#unlock-pdf": "campaign-download" };
  for (const header of headers) {
    const action = header.querySelector(headerAction);
    const id = formatIds[action?.hash] || (!story && action && videoURL(action) ? "campaign-listen" :
      action && /^https?:/.test(action.href) && header.matches(".kg-layout-split") ? "campaign-order" : "");
    if (id && !document.getElementById(id)) {
      header.id = id;
      links.push([id, action.textContent.trim()]);
      if (story && id === "campaign-download") action.dataset.campaignInline = "true";
    }
    if (story && header.matches(".kg-layout-split") && id !== "campaign-download" &&
        header.querySelector(".kg-header-card-subheading > strong")) {
      header.classList.add("lp-campaign-about");
    }
  }
  if (story && heroText) {
    const eyebrow = make("p", "lp-campaign-eyebrow", text("សៀវភៅ", "The book"));
    heroText.prepend(eyebrow);
    for (const header of headers) {
      const label = header.querySelector(".kg-header-card-subheading > strong:first-child");
      if (!label) continue;
      const eyebrow = make("p", "lp-campaign-eyebrow", label.textContent);
      header.querySelector(".kg-header-card-text")?.prepend(eyebrow);
      label.remove();
    }

  }
  const download = document.getElementById("campaign-download");
  if (secondary && download && secondary.hash === "#unlock-pdf") secondary.href = "#campaign-download";

  for (const [index, field] of [...content.querySelectorAll(".kg-signup-card-input")].entries()) {
    field.id = "campaign-signup-email-" + (index + 1);
    field.setAttribute("aria-label", text("អ៊ីមែល", "Email"));
  }

  let answerId = 0;
  // Group the native Toggles without replacing Ghost's buttons or state.
  for (const first of content.querySelectorAll(":scope > .kg-toggle-card")) {
    if (first.parentElement !== content || first.previousElementSibling?.matches(".kg-toggle-card")) continue;
    const group = make("div", "lp-campaign-faq");
    const run = [first];
    for (let card = first.nextElementSibling; card?.matches(".kg-toggle-card"); card = card.nextElementSibling) run.push(card);
    first.before(group);
    group.append(...run);
    const open = (card) => card.dataset.kgToggleState === "open";
    const controls = (card) => card.querySelector(".kg-toggle-card-icon");
    if (story && !run.some(open)) controls(run[0])?.click();
    const updateState = (card) => controls(card)?.setAttribute("aria-expanded", String(open(card)));
    for (const card of run) {
      const answer = card.querySelector(".kg-toggle-content");
      if (answer) {
        answer.id ||= "campaign-answer-" + ++answerId;
        controls(card)?.setAttribute("aria-controls", answer.id);
      }
      updateState(card);
    }
    let replay = false;
    let closing;
    group.addEventListener("click", (event) => {
      const button = event.target.closest(".kg-toggle-card-icon");
      const card = button?.closest(".kg-toggle-card");
      if (!card || replay) return;
      const answer = card.querySelector(".kg-toggle-content");
      closing?.cancel();
      if (!motion() || !open(card) || !answer || !event.detail) return;
      event.stopImmediatePropagation();
      const animation = answer.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-7px)" }],
        { duration: story ? 350 : 200, easing: "ease-in-out" });
      closing = animation;
      animation.onfinish = () => {
        replay = true;
        button.click();
        replay = false;
      };
    }, true);
    const observer = new MutationObserver((records) => {
      for (const { target } of records) {
        updateState(target);
        if (!open(target)) continue;
        for (const other of run) if (other !== target && open(other)) controls(other)?.click();
        if (motion()) target.querySelector(".kg-toggle-content")?.animate(
          [{ opacity: 0, transform: "translateY(-7px)" }, { opacity: 1, transform: "none" }],
          { duration: story ? 350 : 200, easing: "ease-in-out" },
        );
      }
    });
    for (const card of run) observer.observe(card, { attributes: true, attributeFilter: ["data-kg-toggle-state"] });
  }

  const player = (src, label) => {
    const frame = make("iframe", "lp-campaign-player");
    frame.title = label;
    frame.src = src;
    frame.allow = "autoplay; encrypted-media; picture-in-picture";
    frame.allowFullscreen = true;
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    return frame;
  };
  function mediaButton(visual, link) {
    const label = text("ចាក់វីដេអូ", "Play video");
    const closeLabel = text("បិទវីដេអូ", "Close video");
    const play = make("button", "lp-campaign-play");
    play.setAttribute("aria-label", label);
    play.type = "button";
    visual.append(play);
    const show = (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const returnTo = event.currentTarget;
      const src = videoURL(link);
      if (story) {
        const dialog = make("dialog", "lp-campaign-media-dialog");
        dialog.setAttribute("aria-label", label);
        const close = make("button", "", "×");
        close.setAttribute("aria-label", closeLabel);
        close.type = "button";
        close.addEventListener("click", () => dialog.close());
        dialog.append(close, player(src, label));
        main.append(dialog);
        dialog.addEventListener("close", () => { dialog.remove(); returnTo.focus(); }, { once: true });
        dialog.addEventListener("click", (click) => { if (click.target === dialog) dialog.close(); });
        dialog.showModal();
        close.focus();
      } else if (!play.hidden) {
        const close = make("button", "lp-campaign-inline-close", "×");
        close.setAttribute("aria-label", closeLabel);
        close.type = "button";
        const frame = player(src, label);
        const finish = () => { close.remove(); frame.remove(); play.hidden = false; returnTo.focus(); };
        close.addEventListener("click", finish);
        close.addEventListener("keydown", (key) => { if (key.key === "Escape") finish(); });
        visual.append(frame, close);
        play.hidden = true;
        close.focus();
      }
    };
    play.addEventListener("click", show);
    link.addEventListener("click", show);
  }
  for (const card of content.querySelectorAll(":scope > .kg-cta-card")) {
    const link = card.querySelector("a.kg-cta-button[href]");
    if (!link) continue;
    if (/^(mailto:|tel:)/.test(link.getAttribute("href"))) {
      card.classList.add("lp-campaign-contact");
      if (card.nextElementSibling?.matches("ul:has(a[href^='mailto:'],a[href^='tel:'])")) card.nextElementSibling.classList.add("lp-campaign-details");
    }
    const image = card.querySelector(".kg-cta-image-container");
    const heading = card.previousElementSibling;
    const gallery = heading?.matches("h2,h3") && heading.previousElementSibling?.matches(".kg-gallery-card") ? heading.previousElementSibling : null;
    if (videoURL(link) && (gallery || image)) {
      if (gallery) {
        const row = make("div", "lp-campaign-media");
        const copy = make("div", "lp-campaign-media-copy");
        const eyebrow = story && make("p", "lp-campaign-eyebrow", text("វីដេអូ", "Video"));
        gallery.before(row);
        if (eyebrow) copy.append(eyebrow);
        copy.append(heading, card);
        row.append(gallery, copy);
      }
      const visual = gallery || image;
      visual.classList.add("lp-campaign-video-visual");
      mediaButton(visual, link);
    } else if (story && image && !card.classList.contains("lp-campaign-contact")) {
      card.classList.add("lp-campaign-extra");
    }
  }
  for (const header of headers) {
    const link = header.querySelector(headerAction);
    const image = header.querySelector("picture");
    if (!image || !link || header.id !== "campaign-listen") continue;
    const frame = make("div", "lp-campaign-video-visual");
    image.before(frame);
    frame.append(image);
    if (videoURL(link)) {
      mediaButton(frame, link);
    } else {
      const play = make("button", "lp-campaign-play");
      play.type = "button";
      play.setAttribute("aria-label", text("ស្ដាប់ឥឡូវនេះ", "Listen now"));
      play.addEventListener("click", () => {
        link.focus({ preventScroll: true });
        link.click();
      });
      frame.append(play);
    }
  }

  if (preview) return;
  main.setAttribute("data-campaign-motion", "");
  const nav = document.querySelector(".lp-navigation");
  const top = make("a", "lp-campaign-top", "↑");
  top.href = "#";
  top.hidden = true;
  top.setAttribute("aria-label", text("ឡើងទៅខាងលើ", "Back to top"));
  main.append(top);
  const menu = make("details", "lp-campaign-menu");
  const summary = make("summary", "", "☰");
  summary.setAttribute("aria-label", text("តំណក្នុងទំព័រ", "On this page"));
  const destinations = make("div", "");
  for (const [id, title] of links) {
    const link = make("a", "", title);
    link.href = "#" + id;
    destinations.append(link);
  }
  if (destinations.childElementCount) {
    menu.append(summary, destinations);
    nav?.append(menu);
    const shortcut = destinations.cloneNode(true);
    shortcut.className = "lp-campaign-shortcuts";
    nav?.querySelector("nav")?.prepend(shortcut);
    menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && menu.open) { menu.open = false; summary.focus(); }
    });
  }
  let frame;
  const scroll = () => {
    const y = scrollY;
    main.classList.toggle("lp-campaign-scrolled", y > 50);
    top.hidden = y < 600;
  };
  const update = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = null; scroll(); });
  };
  addEventListener("scroll", update, { passive: true });
  scroll();

  let scrollFrame;
  const stopScroll = () => cancelAnimationFrame(scrollFrame);
  for (const event of ["wheel", "touchstart", "keydown"]) addEventListener(event, stopScroll, { passive: true });
  const scrollToSection = (target, duration) => {
    const start = scrollY;
    const end = target ? target.getBoundingClientRect().top + start - (nav?.offsetHeight || 0) : 0;
    if (!motion()) { window.scrollTo(0, end); return; }
    const started = performance.now();
    stopScroll();
    const step = (now) => {
      const progress = Math.min(1, (now - started) / duration);
      window.scrollTo(0, start + (end - start) * (0.5 - Math.cos(Math.PI * progress) / 2));
      if (progress < 1 && motion()) scrollFrame = requestAnimationFrame(step);
    };
    scrollFrame = requestAnimationFrame(step);
  };
  document.addEventListener("click", (event) => {
    const a = event.target.closest?.('a[href^="#campaign-"], .lp-campaign-top');
    if (!a || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = a !== top && document.getElementById(a.hash.slice(1));
    if (a !== top && !target) return;
    event.preventDefault();
    if (menu.open) menu.open = false;
    const focus = target || nav?.querySelector("a");
    if (target) target.tabIndex = -1;
    focus?.focus({ preventScroll: true });
    if (target && location.hash !== a.hash) history.pushState(null, "", a.hash);
    scrollToSection(target, target ? 400 : 500);
  });

  if (!motion() || !("IntersectionObserver" in window)) return;
  // Observe intact headings so Khmer syllables and wrapping stay untouched.
  // An unobserved element is always painted normally.
  const reveal = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      reveal.unobserve(target);
      if (!motion()) continue;
      if (story && target === hero) {
        const phone = matchMedia("(max-width: 760px)").matches;
        target.querySelector(".kg-header-card-image")?.animate(
          [{ transform: phone ? "translate(16px, 48px) rotate(4deg)" : "translate(40px, 120px) rotate(7deg)", opacity: 0 },
            { transform: "none", opacity: 1 }],
          { duration: 1600, delay: 1150, fill: "backwards", easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
        );
      }
      const elements = story && target.matches(".kg-header-card") ?
        [...target.querySelectorAll(".lp-campaign-eyebrow, .kg-header-card-heading, .kg-header-card-subheading, .lp-campaign-actions")].slice(0, 4) :
        [target];
      for (const [index, el] of elements.entries()) {
        const distance = story ? (index === 1 ? 40 : 30) : 20;
        el.animate([{ transform: `translateY(${distance}px)`, opacity: 0 }, { transform: "none", opacity: 1 }],
          {
            duration: story ? 1600 : 600,
            delay: story ? 160 * index : 100,
            fill: "backwards",
            easing: story ? "cubic-bezier(0.23, 1, 0.32, 1)" : "cubic-bezier(0.215, 0.61, 0.355, 1)",
          });
      }
    }
  }, { threshold: 0.15 });
  reduced.addEventListener("change", () => {
    if (reduced.matches) main.getAnimations({ subtree: true }).forEach((animation) => {
      // CSS animations already obey their media queries.
      if (!("animationName" in animation) && !("transitionProperty" in animation)) animation.cancel();
    });
  });
  const targets = story ? ":scope > .kg-header-card, :scope > h2, :scope > .lp-campaign-extra, :scope > .lp-campaign-media" : ":scope > h2";
  for (const item of content.querySelectorAll(targets)) reveal.observe(item);
})();
