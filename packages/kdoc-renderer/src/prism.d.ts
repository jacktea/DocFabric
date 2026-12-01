declare module "prismjs" {
  export interface PrismToken {
    type: string;
    content: PrismTokenStream;
    alias?: string | string[];
    length: number;
  }
  export type PrismTokenStream =
    string | PrismToken | Array<string | PrismToken>;
  export type PrismGrammar = Record<string, unknown>;
  export interface PrismNamespace {
    languages: Record<string, PrismGrammar | undefined>;
    tokenize(text: string, grammar: PrismGrammar): Array<string | PrismToken>;
  }
  const Prism: PrismNamespace;
  export default Prism;
}

declare module "prismjs/components/*" {}
