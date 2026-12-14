(() => {
  const steps = document.querySelectorAll('.tour-steps button');
  const scenes = document.querySelectorAll('.tour-stage figure');
  steps.forEach((step, index) => step.addEventListener('click', () => {
    steps.forEach((item, i) => {
      item.setAttribute('aria-pressed', String(index === i));
      scenes[i].hidden = index !== i;
    });
  }));

  const search = document.querySelector('.faq-search input');
  search?.addEventListener('input', () => {
    const query = search.value.toLowerCase().trim();
    let matches = 0;
    for (const group of document.querySelectorAll('.answer-group')) {
      for (const item of group.querySelectorAll('details')) {
        item.hidden = !item.textContent.toLowerCase().includes(query);
        if (!item.hidden) matches++;
      }
      group.hidden = !group.querySelector('details:not([hidden])');
    }
    document.querySelector('#no-results').hidden = matches > 0;
  });

  const options = document.querySelectorAll('.plan-focus button');
  options.forEach((option, index) => option.addEventListener('click', () => {
    options.forEach(item => item.setAttribute('aria-pressed', String(item === option)));
    document.querySelector('#tiers').classList.toggle('compare-live', index === 1);
  }));
})();
