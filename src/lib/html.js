// HTML escaping shared by the consent screen and the public pages.
export const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
