// A stable id per object, for memo keys.
const IDS = new WeakMap<object, number>();
let nextId = 0;
export const idOf = (value: object): number => {
  let id = IDS.get(value);
  if (id === undefined) {
    id = nextId++;
    IDS.set(value, id);
  }
  return id;
};

export const idOrNone = (value: object | undefined): string => (value ? String(idOf(value)) : '');
