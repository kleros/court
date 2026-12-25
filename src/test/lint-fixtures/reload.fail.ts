// Reloading the page, in each form the app could write it.
location.reload();
window.location.reload();
document.location.reload();
export const reloadLater = () => globalThis.location.reload;
