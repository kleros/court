// Rewriting the address bar in place, which is not a reload.
window.history.replaceState(window.history.state, "", "/1/");
export const action = "reload";
