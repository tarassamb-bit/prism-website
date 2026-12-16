document.querySelectorAll('.library').forEach(library => {
  const filters = library.querySelector('.filters');
  filters.hidden = false;
  filters.addEventListener('click', event => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    const kind = button.dataset.filter;
    filters.querySelectorAll('button').forEach(item => item.setAttribute('aria-pressed', item === button));
    library.querySelectorAll('.story').forEach(card => {
      card.hidden = kind !== '0' && card.dataset.kind !== kind;
    });
  });
});
