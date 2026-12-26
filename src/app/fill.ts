// Puts values into "{name}" places. In one pass and with a function, because a value such as
// a file name may hold "$&" or braces of its own.
export const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (place, key: string) => Object.hasOwn(vars, key) ? String(vars[key]) : place);
