const shim = new URL("./react.js", import.meta.url).pathname;

/** Resolve React's packages to Preact's compatible layer (react.js), for the app and its tests alike. */
export const reactAliases = [
  { find: /^react$/, replacement: shim },
  { find: /^react-dom$/, replacement: shim },
  { find: /^react-dom\/client$/, replacement: "preact/compat/client" },
  { find: /^react-dom\/server$/, replacement: "preact/compat/server" },
  { find: /^react\/jsx-runtime$/, replacement: "preact/compat/jsx-runtime" },
  { find: /^react\/jsx-dev-runtime$/, replacement: "preact/compat/jsx-dev-runtime" },
];
