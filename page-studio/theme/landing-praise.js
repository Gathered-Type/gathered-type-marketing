// The marker opts into a testimonial section. Ordinary Ghost quotes retain
// their original markup and styling. The underlying cards also read without JS.
(() => {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const draft = /^\/p\/[^/]+\/?$/.test(location.pathname) || window.self !== window.top;
  const copy = document.getElementById("lp-testimonials-copy")?.dataset;
  const localeOf = node => node.closest("[lang]")?.lang || "en";
  const english = {
    title: "Testimonials", previous: "Previous testimonial", next: "Next testimonial",
    stop: "Stop automatic testimonials", position: "Testimonial __NUMBER__",
  };
  const khmer = {
    title: "មតិអ្នកអាន", previous: "មតិមុន", next: "មតិបន្ទាប់",
    stop: "បញ្ឈប់ការប្ដូរមតិដោយស្វ័យប្រវត្តិ", position: "មតិអ្នកអានទី __NUMBER__",
  };
  const labels = node => {
    const locale = localeOf(node);
    if (locale === "en" && locale !== document.documentElement.lang) return english;
    return copy || (locale.startsWith("km") ? khmer : english);
  };

  function carousel(section, slides, controls) {
    const locale = localeOf(section);
    const t = labels(section);
    const count = new Intl.NumberFormat(locale, locale.startsWith("km") ? { numberingSystem: "khmr" } : {});
    const el = (tag, className) => Object.assign(document.createElement(tag), { className });
    const button = (name, text) => {
      const node = el("button", "lp-praise-button");
      node.type = "button";
      node.setAttribute("aria-label", name);
      node.textContent = text;
      return node;
    };
    const previous = button(t.previous, "‹");
    const next = button(t.next, "›");
    const stop = button(t.stop, "Ⅱ");
    const status = el("span", "lp-praise-status");
    status.setAttribute("role", "status");
    const dots = slides.map((_, index) => button(
      t.position.replace("__NUMBER__", count.format(index + 1)), ""));
    const dotRow = el("div", "lp-praise-dots");
    dotRow.append(...dots);
    controls.append(previous, dotRow, next, stop, status);

    let active = 0;
    let timer;
    let stopped = false;
    let inView = !("IntersectionObserver" in window);
    let hovering = false;
    let focused = false;
    let touching = false;
    const auto = () => !motion.matches && !draft && !stopped;
    const schedule = () => {
      clearTimeout(timer);
      stop.hidden = motion.matches || draft;
      stop.setAttribute("aria-disabled", String(stopped));
      if (auto() && inView && !hovering && !focused && !touching && !document.hidden) {
        timer = setTimeout(() => {
          show(active + 1, 1);
          schedule();
        }, 10_000);
      }
    };
    function show(index, direction = 0, announce = false) {
      const previous = active;
      active = (index + slides.length) % slides.length;
      slides.forEach((slide, i) => {
        slide.inert = i !== active;
        slide.setAttribute("aria-hidden", String(i !== active));
        dots[i].setAttribute("aria-current", String(i === active));
      });
      const position = `${count.format(active + 1)} / ${count.format(slides.length)}`;
      status.setAttribute("aria-live", announce ? "polite" : "off");
      status.textContent = position;
      if (previous !== active && direction && !motion.matches && !draft) {
        slides[active].getAnimations().forEach((animation) => animation.cancel());
        slides[active].animate(
          [{ transform: `translateX(${direction * 28}px)`, opacity: 0 }, { transform: "none", opacity: 1 }],
          { duration: 500, easing: "ease" },
        );
      }
    }
    const choose = (index) => {
      stopped = true;
      show(index, index < active ? -1 : 1, true);
      schedule();
    };
    previous.addEventListener("click", () => choose(active - 1));
    next.addEventListener("click", () => choose(active + 1));
    stop.addEventListener("click", () => { stopped = true; schedule(); });
    dots.forEach((dot, index) => dot.addEventListener("click", () => choose(index)));
    controls.addEventListener("keydown", (event) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      choose(active + step);
    });
    section.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "mouse") { hovering = true; schedule(); }
    });
    section.addEventListener("pointerleave", () => { hovering = false; schedule(); });
    section.addEventListener("focusin", () => { focused = true; schedule(); });
    section.addEventListener("focusout", (event) => { focused = section.contains(event.relatedTarget); schedule(); });
    section.addEventListener("touchstart", () => { touching = true; schedule(); }, { passive: true });
    for (const event of ["touchend", "touchcancel"]) {
      section.addEventListener(event, (touch) => { touching = touch.touches.length > 0; schedule(); }, { passive: true });
    }
    if ("IntersectionObserver" in window) {
      const observer = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; schedule(); }, { threshold: 0.25 });
      observer.observe(section);
    }
    motion.addEventListener("change", schedule);
    document.addEventListener("visibilitychange", schedule);
    show(0);
    schedule();
  }

  for (const marker of document.querySelectorAll('main .gh-content > [data-lp-testimonials]')) {
    const section = document.createElement("section");
    section.className = "lp-testimonials";
    section.setAttribute("aria-label", labels(marker).title);
    const heading = marker.nextElementSibling?.matches("h2, h3") ? marker.nextElementSibling : null;
    let node = (heading || marker).nextElementSibling;
    const slides = [];
    while (node) {
      const portrait = node.matches(".kg-image-card:has(img)") && node.nextElementSibling?.matches("blockquote") ? node : null;
      const quote = portrait ? portrait.nextElementSibling : node;
      if (!quote.matches("blockquote")) break;

      const next = quote.nextElementSibling;
      const parts = quote.innerText.split(/\n+/).map((line) => line.trim()).filter(Boolean);
      const attribution = parts.findIndex((line, index) => index > 0 && /^—\s+\S/.test(line));
      if (attribution < 1) break;
      const slide = document.createElement("figure");
      slide.className = "lp-testimonial";
      const meta = document.createElement("figcaption");
      meta.className = "lp-testimonial-person";
      const name = document.createElement("strong");
      name.textContent = parts[attribution].replace(/^—\s+/, "");
      if (portrait) meta.append(portrait.querySelector("img"));
      const byline = document.createElement("span");
      byline.append(name);
      if (parts[attribution + 1]) {
        const role = document.createElement("small");
        role.textContent = parts.slice(attribution + 1).join(" ");
        byline.append(role);
      }
      meta.append(byline);
      const lineBreak = [...quote.querySelectorAll("br")].find((br) => /^\s*—\s+\S/.test(br.nextSibling?.textContent || ""));
      if (lineBreak) {
        const range = document.createRange();
        range.setStartBefore(lineBreak);
        range.setEndAfter(quote.lastChild);
        range.deleteContents();
      } else {
        quote.textContent = parts.slice(0, attribution).join("\n");
      }
      slide.append(quote, meta);
      portrait?.remove();
      slides.push(slide);
      node = next;
    }
    if (!slides.length) continue;
    marker.after(section);
    if (heading) {
      section.append(heading);
      section.setAttribute("aria-label", heading.textContent.trim());
    }
    const track = document.createElement("div");
    track.className = "lp-praise-track";
    track.append(...slides);
    section.append(track);
    if (slides.length > 1 && marker.closest(".lp-look-launch, .lp-look-author, .lp-look-spotlight, .lp-look-showcase")) {
      section.classList.add("lp-praise");
      const controls = document.createElement("div");
      controls.className = "lp-praise-controls";
      section.append(controls);
      carousel(section, slides, controls);
    }
  }
})();
