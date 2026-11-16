import { Fragment } from "react";
import { parseHighlightTokens } from "./highlightTokens.ts";

export function HighlightText({
  text,
  markClassName = "rounded-sm bg-amber-200/90 px-0.5 font-medium text-slate-950",
}: {
  text: string;
  markClassName?: string;
}) {
  const tokens = parseHighlightTokens(text);
  return (
    <>
      {tokens.map((token, index) =>
        token.highlighted ? (
          <mark key={index} className={markClassName}>
            {token.text}
          </mark>
        ) : (
          <Fragment key={index}>{token.text}</Fragment>
        ),
      )}
    </>
  );
}
