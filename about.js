// Lists every route and its sources on the page, straight from the dataset.
const { ROUTES } = await import('./routes.js' + new URL(import.meta.url).search);

export function fill(list, tally) {
  const sourced = ROUTES.filter(route => route.sourced).length;
  tally.textContent = `Of ${ROUTES.length} routes, ${sourced} have at least one figure taken from a source and ${ROUTES.length - sourced} are estimates throughout.`;
  for (const route of ROUTES) {
    const item = document.createElement('li');
    const name = document.createElement('b');
    name.textContent = route.name;
    item.append(
      name,
      route.sourced ? `. Sources cover ${route.sourced}. ` : '. No source yet, all figures are estimates.',
    );
    route.sources.forEach((source, i) => {
      const link = document.createElement('a');
      link.href = source.url;
      link.textContent = source.title;
      item.append(i ? '; ' : '', link);
    });
    list.append(item);
  }
}
