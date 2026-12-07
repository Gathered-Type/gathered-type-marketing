import spanish from './studio-es.mjs';

const languages = {
  en: {name: 'English', messages: {}},
  es: {name: 'Español', messages: spanish},
};
const storageKey = 'gathered-type-studio-language';
const installedStaffLocale = '';
let language = installedStaffLocale || 'en';
try {
  const saved = localStorage.getItem(storageKey);
  if (!installedStaffLocale && Object.hasOwn(languages, saved)) language = saved;
} catch {}

export function studioLanguage() {
  return language;
}

export function t(english, values = {}) {
  const messages = languages[language].messages;
  const message = Object.hasOwn(messages, english) ? messages[english] : english;
  return message.replace(/\{(\w+)\}/g, (token, name) =>
    Object.hasOwn(values, name) ? String(values[name]) : token);
}

export function studioLanguageSelect(onChange) {
  if (installedStaffLocale) return document.createDocumentFragment();
  const wrapper = document.createElement('div');
  wrapper.className = 'plm-studio-language';
  const label = document.createElement('label');
  const select = document.createElement('select');
  select.className = 'input';
  select.id = 'plm-studio-language';
  label.htmlFor = select.id;
  label.textContent = t('Studio language');
  for (const [code, {name}] of Object.entries(languages)) {
    const option = document.createElement('option');
    option.value = code;
    option.lang = code;
    option.textContent = name;
    select.append(option);
  }
  select.value = language;
  select.addEventListener('change', () => {
    if (!Object.hasOwn(languages, select.value)) return;
    language = select.value;
    try {
      localStorage.setItem(storageKey, language);
    } catch {}
    onChange();
  });
  wrapper.append(label, select);
  return wrapper;
}
