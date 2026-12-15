export const findElement = <E extends HTMLElement>(id: string): E => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`This page has no #${id}.`);
  return element as E;
};
