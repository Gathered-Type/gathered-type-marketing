// The settings page has its own URL and uses the same Ghost session as Studio.
export function addBackupShortcut({ shortcuts, prefix, h, t }) {
  fetch(prefix + "backups", { credentials: "same-origin", cache: "no-store" }).then(async (response) => {
    await response.arrayBuffer();
    if (!response.ok || !shortcuts.isConnected) return;
    const link = h("a", "btn", t("Backups"));
    link.dataset.variant = "outline";
    link.href = prefix + "backups/settings";
    shortcuts.append(link);
  }).catch(() => {});
}

async function mountBackupSettings(root) {
  const prefix = new URL("./", import.meta.url).pathname;
  const path = prefix + "backups";
  const { studioLanguage, t } = root.dataset.translated === "true" ? await import("./studio-language.mjs") : {
    studioLanguage: () => "en",
    t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (token, name) => values[name] ?? token),
  };
  document.documentElement.lang = studioLanguage();
  document.title = t("Backups");
  root.querySelector("[role=status]").textContent = t("Loading backups…");

  function h(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (["input", "select"].includes(tag)) node.classList.add("input");
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function action(label, run) {
    const button = h("button", "btn", label);
    button.type = "button";
    button.dataset.variant = "outline";
    if (run) button.addEventListener("click", run);
    return button;
  }

  const messages = {
    backup_forbidden: "Sign in as the Ghost Owner or an Administrator.",
    backup_auth_unavailable: "Ghost could not verify the staff session.",
    backup_failed: "The backup could not be completed.",
    database_config: "The backup database connection is not configured.",
    state_grant_create: "The backup account needs a direct CREATE grant on the Studio state database.",
    state_grant_select: "The backup account needs a direct SELECT grant on the Studio state database.",
    state_grant_insert: "The backup account needs a direct INSERT grant on the Studio state database.",
    state_grant_update: "The backup account needs a direct UPDATE grant on the Studio state database.",
    state_unavailable: "Backup settings and history are temporarily unavailable.",
    storage_unconfigured: "Backup storage is not configured.",
    storage_config: "The backup storage configuration is invalid.",
    invalid_settings: "Choose a frequency and a retention between 2 and 365.",
    dump_permissions: "MySQL rejected the backup account’s permissions.",
    dump_grant_select: "The backup account needs a direct SELECT grant on the MySQL database.",
    dump_grant_show_view: "The backup account needs a direct SHOW VIEW grant on the MySQL database.",
    dump_grant_trigger: "The backup account needs a direct TRIGGER grant on the MySQL database.",
    dump_grant_event: "The backup account needs a direct EVENT grant on the MySQL database.",
    dump_grant_show_routine: "The backup account needs a direct SHOW_ROUTINE grant ON *.*.",
    dump_connection: "The backup could not connect to MySQL or lost its connection.",
    dump_missing: "The Studio image does not contain mysqldump.",
    dump_client: "The Studio image needs an Oracle MySQL dump client.",
    dump_version: "Build the Studio image with a MySQL client from the server’s release series or newer.",
    dump_non_innodb: "A database contains tables that cannot be backed up consistently with an InnoDB snapshot.",
    dump_failed: "mysqldump exited before creating a complete backup.",
    content_unconfigured: "Ghost files backup is not configured. Mount the content volume read-only in Page Studio.",
    backup_busy: "A backup is already running.",
    content_identity: "The mounted volume could not be verified against Ghost’s active theme and content marker.",
    content_confirmation_stale: "This backup is no longer available for confirmation. Refresh the page.",
    retention_held: "Retention is paused because this backup lost more than half of its files or file bytes.",
    content_unavailable: "Page Studio cannot read the Ghost content volume.",
    content_incomplete: "The files backup was incomplete because part of the content could not be read.",
    content_empty: "The files backup found no stable files to archive.",
    archive_failed: "The files archive could not be created. Check the content volume and archive limits.",
    storage_manifest: "The verified files backup report could not be stored.",
    storage_upload: "The backup could not be uploaded.",
    storage_verify: "The uploaded backup could not be verified.",
    storage_too_large: "The backup is too large for the configured multipart size.",
    storage_cleanup: "An incomplete upload may still need storage lifecycle cleanup.",
    timeout: "The backup reached its time limit.",
    lock_lost: "The backup lost its MySQL job lock.",
    interrupted: "The backup was interrupted before its result was recorded.",
    retention_failed: "The backup succeeded, but older backups could not be removed.",
  };
  const explain = (code) => t(messages[code] ?? messages.backup_failed);

  async function request(resource = "", input) {
    let response, data;
    try {
      response = await fetch(path + resource, {
        credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json" },
        ...(input === undefined ? {} : { method: "POST", body: JSON.stringify(input) }),
      });
      data = await response.json();
    } catch { throw new Error(t("Could not reach the backup service.")); }
    if (!response.ok) throw new Error(explain(data.errors?.[0]?.code));
    return data;
  }

  let data;
  try { data = await request(); }
  catch (error) {
    root.querySelector("[role=status]").textContent = error.message;
    return;
  }
  let busy = false;
  root.classList.add("plm-manage");
  root.setAttribute("aria-labelledby", "studio-backups-title");
  const title = h("h1", "", t("Backups"));
  title.id = "studio-backups-title";
  const header = h("header");
  const back = h("a", "", t("Back to Ghost Admin"));
  back.href = "/admin/";
  header.append(title, back);
  const content = h("div", "plm-manage-list");
  const status = h("p", "plm-status");
  status.setAttribute("role", "status");
  const frequencies = { off: "Off", daily: "Daily", weekly: "Weekly", monthly: "Monthly" };
  const outcomes = { running: "Running", succeeded: "Succeeded", failed: "Failed" };
  const field = (label, input) => {
    const node = h("label", "plm-setting-field");
    node.append(h("span", "", t(label)), input);
    return node;
  };
  const panels = [];

  function panel(kind, label) {
    const form = h("form");
    const details = h("div");
    const history = h("ul");
    const frequency = h("select");
    const retention = h("input");
    retention.type = "number";
    retention.min = "2";
    retention.max = "365";
    retention.step = "1";
    retention.required = true;
    for (const [value, text] of Object.entries(frequencies)) {
      const option = h("option", "", t(text));
      option.value = value;
      frequency.append(option);
    }
    const save = action(t("Save schedule"));
    save.type = "submit";
    const run = action(t("Back up now"), async () => {
      busy = true;
      render();
      status.textContent = t("Starting backup…");
      try {
        const result = await request("/run?kind=" + kind, {});
        if (result.outcome === "already_running") status.textContent = t("A backup is already running.");
        await refresh(result.id, kind);
      } catch (error) { status.textContent = error.message; }
      finally { busy = false; render(); }
    });
    form.append(field("Frequency", frequency), field("Backups to keep", retention), save);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      busy = true;
      render();
      try {
        data = await request("?kind=" + kind, { frequency: frequency.value, retention: retention.valueAsNumber });
        render(true);
        status.textContent = t("Backup schedule saved.");
      } catch (error) { status.textContent = error.message; }
      finally { busy = false; render(); }
    });
    const section = h("section", "plm-signup-settings");
    const heading = h("h2", "", t(label));
    heading.id = "backup-" + kind;
    section.setAttribute("aria-labelledby", heading.id);
    section.append(heading, form, run, details, h("h3", "", t("Recent runs")), history);
    content.append(section);
    panels.push({ kind, frequency, retention, save, run, details, history });
  }

  const storageStatus = h("p");
  content.append(storageStatus, h("p", "", t(
    "Only backups with matching receipts in Studio’s state are managed. Objects without receipts are unmanaged and stay in storage.",
  )));
  panel("database", "Database backups");
  panel("files", "Ghost files backups");
  root.replaceChildren(header, content, status);

  const date = (time) => time ? new Intl.DateTimeFormat(studioLanguage(), {
    dateStyle: "medium", timeStyle: "short",
  }).format(time) : t("None");
  const size = (bytes) => bytes == null ? "" : new Intl.NumberFormat(studioLanguage(), {
    style: "unit", unit: "byte", notation: "compact",
  }).format(bytes);

  const report = (kind) => kind === "files" ? data.files : data;
  const runningKind = () => data.running ? "database" : data.files.running ? "files" : null;

  function render(updateForm = false) {
    storageStatus.textContent = data.storageError ? explain(data.storageError) :
      data.storageConfigured ? t("Backup storage is configured.") :
        t("Backup storage is not configured. Set {variables} on the server.", { variables: data.storageVariables.join(", ") });
    for (const { kind, frequency, retention, save, run, details, history } of panels) {
      const current = report(kind);
      if (updateForm) {
        frequency.value = current.settings.frequency;
        retention.value = current.settings.retention;
      }
      save.disabled = frequency.disabled = retention.disabled = Boolean(current.stateError || busy);
      run.disabled = !current.canRun || Boolean(runningKind() || busy);

      const success = current.lastSuccess;
      const failure = current.lastFailure;
      details.replaceChildren(
        h("p", "", t("Last success: {date}{size}", { date: date(success?.finishedAt), size: success ? " · " + size(success.bytes) : "" })),
        h("p", "", t("Last failure: {date}{error}", { date: date(failure?.finishedAt), error: failure ? " · " + explain(failure.error) : "" })),
        h("p", "", t("Next backup due: {date}", { date: date(current.nextAt) })),
      );
      if (current.content && current.content !== "ready")
        details.prepend(h("p", "", explain("content_" + current.content)));
      if (current.retentionHold) {
        const id = current.retentionHold;
        const confirm = action(t("Accept smaller backup and resume retention"), async () => {
          busy = true;
          render();
          try {
            data = await request("/confirm-shrink", { id });
            status.textContent = data.retentionWarning ? explain(data.retentionWarning) : t("Smaller backup accepted.");
            render(true);
          } catch (error) { status.textContent = error.message; }
          finally { busy = false; render(); }
        });
        confirm.disabled = busy || Boolean(runningKind());
        details.append(h("p", "", explain("retention_held")), confirm);
      }
      if (failure?.problemPath) details.append(h("p", "", t("Unreadable path: {path}", {
        path: JSON.stringify(failure.problemPath),
      })));
      if (current.stateError || current.databaseError) details.append(h("p", "", explain(current.stateError ?? current.databaseError)));
      history.replaceChildren(...current.history.map((entry) => {
        const parts = [date(entry.finishedAt ?? entry.startedAt), t(outcomes[entry.status]),
          t(entry.triggerKind === "manual" ? "Manual" : "Scheduled")];
        if (entry.bytes != null) parts.push(size(entry.bytes));
        if (entry.fileCount != null) parts.push(t("Files: {count}", { count: entry.fileCount }));
        if (entry.skipped) parts.push(t("Skipped: {count}", { count: entry.skipped }));
        if (entry.error) parts.push(explain(entry.error));
        if (entry.warning) parts.push(explain(entry.warning));
        if (entry.problemPath) parts.push(t("Unreadable path: {path}", { path: JSON.stringify(entry.problemPath) }));
        if (entry.pruned) parts.push(t("Pruned"));
        else if (entry.managed) parts.push(t("Managed receipt"));
        else if (entry.unmanaged) parts.push(t("Unmanaged"));
        parts.push(entry.id);
        return h("li", "", parts.join(" · "));
      }));
      if (!current.history.length) history.append(h("li", "", t("No backup runs yet.")));
    }
  }

  async function refresh(id, kind) {
    do {
      data = await request(id ? "?" + new URLSearchParams({ run: id, kind }) : "");
      if (!root.isConnected) return;
      render();
      kind = id ? kind : runningKind();
      if (!kind) return;
      const current = report(kind);
      const entry = id ? current.run : current.running;
      if (current.stateError) throw new Error(explain(current.stateError));
      if (entry?.status !== "running") {
        if (entry?.status === "succeeded") status.textContent = entry.warning ?
          explain(entry.warning) : t("Backup completed.");
        if (entry?.status === "failed") status.textContent = explain(entry.error);
        return;
      }
      id = entry.id;
      status.textContent = t("Backup running. You can close this window while it finishes.");
      await new Promise((resolve) => setTimeout(resolve, 3000));
    } while (root.isConnected);
  }

  render(true);
  const active = runningKind();
  if (active) refresh(report(active).running.id, active).catch((error) => { status.textContent = error.message; });
}

const page = document.getElementById("studio-backup-page");
if (page) mountBackupSettings(page).catch(() => {
  page.querySelector("[role=status]").textContent = "Backups could not be loaded.";
});
