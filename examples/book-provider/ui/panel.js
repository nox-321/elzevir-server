// Panneau du module d'exemple. Ni script en ligne ni adresse distante : la politique de sécurité les refuse.

const TEXTS = {
  fr: {
    title: 'Chercher un livre',
    label: 'Titre ou auteur',
    search: 'Chercher',
    searching: 'Recherche…',
    found: (count) => (count === 0 ? 'Aucun livre trouvé.' : count === 1 ? '1 livre trouvé.' : `${count} livres trouvés.`),
    add: 'Ajouter',
    addLabel: (title) => `Ajouter « ${title} »`,
    adding: 'Ajout…',
    added: (title) => `« ${title} » ajouté à la bibliothèque.`,
    present: (title) => `« ${title} » est déjà dans la bibliothèque.`,
    removed: (title) => `« ${title} » a été supprimé de la bibliothèque : il n'est pas remis.`,
    outcomes: { added: 'Ajouté', present: 'Présent', removed: 'Supprimé' },
    failed: "Le serveur n'a pas répondu.",
  },
  en: {
    title: 'Find a book',
    label: 'Title or author',
    search: 'Search',
    searching: 'Searching…',
    found: (count) => (count === 0 ? 'No book found.' : count === 1 ? '1 book found.' : `${count} books found.`),
    add: 'Add',
    addLabel: (title) => `Add “${title}”`,
    adding: 'Adding…',
    added: (title) => `“${title}” added to the library.`,
    present: (title) => `“${title}” is already in the library.`,
    removed: (title) => `“${title}” was deleted from the library: it is not put back.`,
    outcomes: { added: 'Added', present: 'In library', removed: 'Deleted' },
    failed: 'The server did not answer.',
  },
};

const params = new URLSearchParams(location.search);
const language = params.get('lang') === 'fr' ? 'fr' : 'en';
const texts = TEXTS[language];
// Avant l'affichage de la page, pour ne pas la montrer d'abord dans l'autre thème.
document.documentElement.lang = language;
document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';

/** Appelle une route du module. L'adresse est relative au panneau : `/api/modules/<id>/panel/`. */
async function call(route, init) {
  const response = await fetch(`../runtime/${route}`, init).catch(() => {
    throw new Error(texts.failed);
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? texts.failed);
  return data;
}

document.addEventListener('DOMContentLoaded', () => {
  const query = document.getElementById('query');
  const status = document.getElementById('status');
  const results = document.getElementById('results');
  let searches = 0;

  document.title = texts.title;
  for (const element of document.querySelectorAll('[data-text]')) element.textContent = texts[element.dataset.text];

  function say(message, isError = false) {
    status.textContent = message;
    status.classList.toggle('error', isError);
  }

  async function add(book, button) {
    button.disabled = true;
    button.textContent = texts.adding;
    try {
      const { status: outcome } = await call('add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: book.id }),
      });
      say(texts[outcome](book.title));
      button.textContent = texts.outcomes[outcome];
      if (outcome === 'added') window.parent.postMessage({ type: 'elzevir:reload' }, location.origin);
    } catch (error) {
      say(error.message, true);
      button.textContent = texts.add;
      button.disabled = false;
    }
  }

  function show(book) {
    const item = document.createElement('li');
    const cover = document.createElement('img');
    cover.src = book.cover;
    cover.alt = '';
    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = book.title;
    const author = document.createElement('span');
    author.textContent = book.author;
    text.append(title, author);
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = texts.add;
    button.setAttribute('aria-label', texts.addLabel(book.title));
    button.addEventListener('click', () => {
      button.removeAttribute('aria-label');
      void add(book, button);
    });
    item.append(cover, text, button);
    return item;
  }

  document.getElementById('search').addEventListener('submit', async (event) => {
    event.preventDefault();
    const current = ++searches;
    say(texts.searching);
    try {
      const found = await call(`search?${new URLSearchParams({ q: query.value })}`);
      if (current !== searches) return;
      results.replaceChildren(...found.results.map(show));
      say(texts.found(found.results.length));
    } catch (error) {
      if (current === searches) say(error.message, true);
    }
  });
});
