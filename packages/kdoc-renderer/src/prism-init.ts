import Prism from "prismjs";

// Prism component modules register themselves onto `globalThis.Prism`.
(globalThis as { Prism?: typeof Prism }).Prism = Prism;

export { Prism };
