// Searchable combobox for the vanilla Ghost staff shell. Focus stays in the
// input while Arrow keys move the active option; Enter selects, Escape closes.
export function shopPicker({h, api, prefix, onChoose, selected}) {
  const list = h('div', {id:'nbw-shop-options', role:'listbox', 'aria-label':'Shop books'});
  const message = h('p', {class:'nbw-hint', role:'status', 'aria-live':'polite'});
  const more = h('button', {class:'nbw-btn nbw-btn-quiet', type:'button', text:'Load more books', hidden:true});
  const popup = h('div', {class:'nbw-shop-popup', hidden:true}, list, message, more);
  const input = h('input', {id:'nbw-shop-search', type:'search', role:'combobox', autocomplete:'off',
    'aria-autocomplete':'list', 'aria-controls':list.id, 'aria-expanded':'false',
    placeholder:'Search by Khmer or English title, author, or SKU'});
  const wrap = h('div', {class:'nbw-shop-picker'}, h('label', {for:input.id, text:'Start with a book from the shop'}),
    h('p', {class:'nbw-hint', text:'Import the details and choose a flat cover from its gallery. You can edit every field below.'}),
    input, popup, selected ? h('p', {class:'nbw-hint', text:`Selected: ${selected.title?.km || selected.title?.en || selected.sku}`}) : null);
  let books = [], active = -1, timer, request = 0, controller, loading = false;
  const open = yes => { popup.hidden = !yes; input.setAttribute('aria-expanded',String(yes)); if (!yes) input.removeAttribute('aria-activedescendant'); };
  const activate = index => {
    active = index;
    [...list.children].forEach((node,i) => node.setAttribute('aria-selected',String(i === index)));
    if (index >= 0) {
      input.setAttribute('aria-activedescendant',`nbw-shop-option-${index}`);
      list.children[index]?.scrollIntoView({block:'nearest'});
    } else input.removeAttribute('aria-activedescendant');
  };
  const choose = async book => {
    open(false); controller?.abort(); ++request;
    input.value = book.title?.km || book.title?.en || book.sku;
    await onChoose(book);
  };
  async function search(append = false) {
    const token = ++request;
    controller?.abort(); controller = new AbortController(); loading = true;
    const offset = append ? books.length : 0;
    if (!append) { books = []; list.replaceChildren(); activate(-1); }
    open(true); more.hidden = true; message.textContent = 'Loading shop books…';
    try {
      const data = await api(`${prefix}shop-books?q=${encodeURIComponent(input.value.trim())}&offset=${offset}`, {signal:controller.signal});
      if (token !== request || !wrap.isConnected) return;
      books.push(...data.books);
      list.replaceChildren(...books.map((book,i) => h('div', {id:`nbw-shop-option-${i}`, class:'nbw-shop-option', role:'option', 'aria-selected':'false',
        onmousedown:e => e.preventDefault(), onclick:() => choose(book)},
        book.images?.length ? h('img', {src:`${prefix}shop-books?id=${encodeURIComponent(book.id)}&image=${book.images[0].index}`, alt:'', loading:'lazy'}) : h('span', {class:'nbw-shop-placeholder', text:'▤'}),
        h('span', {}, h('strong', {text:book.title?.km || book.title?.en || book.sku}),
          h('small', {text:[book.title?.en, book.author, book.sku, book.active ? '' : 'Inactive'].filter(Boolean).join(' · ')}))
      )));
      activate(-1);
      message.textContent = books.length ? `${books.length} books shown. Use ↑ and ↓ to browse, Enter to select.` : 'No matching books. Try another search, or enter the details below.';
      more.hidden = !data.more;
    } catch(error) {
      if (token === request && error.name !== 'AbortError') { message.textContent = error.message; more.hidden = false; more.textContent = 'Try again'; }
    } finally { if (token === request) loading = false; }
  }
  input.addEventListener('focus', () => { if (popup.hidden) search(); });
  input.addEventListener('input', () => { clearTimeout(timer); controller?.abort(); ++request; list.replaceChildren(); books=[]; activate(-1); more.hidden=true; timer=setTimeout(() => search(),200); });
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape') { if (!popup.hidden) { e.preventDefault(); e.stopPropagation(); clearTimeout(timer); controller?.abort(); ++request; open(false); } }
    if (['ArrowDown','ArrowUp'].includes(e.key)) {
      e.preventDefault(); if (popup.hidden) return search();
      if (books.length) activate(active < 0 ? (e.key === 'ArrowDown' ? 0 : books.length-1) : (active + (e.key === 'ArrowDown' ? 1 : books.length-1)) % books.length);
    }
    if (e.key === 'Enter') { e.preventDefault(); if (!popup.hidden && active >= 0 && books[active] && !loading) choose(books[active]); }
  });
  more.addEventListener('click', () => { input.focus({preventScroll:true}); more.textContent='Load more books'; search(books.length > 0); });
  wrap.addEventListener('focusout', e => { if (!wrap.contains(e.relatedTarget)) { clearTimeout(timer); controller?.abort(); ++request; open(false); } });
  return wrap;
}
