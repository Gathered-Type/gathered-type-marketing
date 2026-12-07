// Backward-compatible entry point for existing contest embeds.
import('/_gathered-type/signup-form.mjs').then(({mount})=>mount('contest')).catch(()=>{
  for(const host of document.querySelectorAll('[data-gathered-type-contest]'))host.textContent=host.dataset.loadError || (!(host.dataset.language || host.closest('[lang]')?.lang)?.startsWith('km')?'The entry form could not load. Please refresh this page.':'មិនអាចបើកទម្រង់បានទេ។ សូមបើកទំព័រនេះម្ដងទៀត។');
});
