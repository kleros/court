// The part of jsdom's API the tests use: the package ships no types, and the app never imports it.
declare module "jsdom" {
  export class JSDOM {
    constructor(
      html?: string,
      options?: { readonly url?: string; readonly runScripts?: "dangerously" | "outside-only" },
    );
    readonly window: Window & typeof globalThis;
  }
}
