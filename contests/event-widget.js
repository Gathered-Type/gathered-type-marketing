// The form lives in the template; staff edit its settings through the page editor.
import('/_gathered-type/signup-form.mjs').then(({mount})=>mount('event')).catch(()=>{
  for(const host of document.querySelectorAll('[data-gathered-type-event]'))host.textContent=host.dataset.loadError || (!(host.dataset.language || host.closest('[lang]')?.lang)?.startsWith('km')?'The signup form could not load. Please refresh this page.':'មិនអាចបើកទម្រង់បានទេ។ សូមបើកទំព័រនេះម្ដងទៀត។');
});
