import "./setup-dom.ts";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { testWindow } from "./setup-dom.ts";

export interface MountedDom {
  window: typeof testWindow;
  document: Document;
  container: HTMLDivElement;
  render: (element: React.ReactElement) => Promise<void>;
  cleanup: () => Promise<void>;
}

/**
 * Mounts an interactive React 19 root inside the shared happy-dom document.
 */
export async function mountInDom(
  initialElement: React.ReactElement,
): Promise<MountedDom> {
  testWindow.document.body.innerHTML = "";
  testWindow.localStorage.clear();
  const container = testWindow.document.createElement(
    "div",
  ) as unknown as HTMLDivElement;
  testWindow.document.body.appendChild(container as unknown as Node);

  let root: Root | null = null;
  await act(async () => {
    root = createRoot(container);
    root.render(initialElement);
  });

  return {
    window: testWindow,
    document: testWindow.document as unknown as Document,
    container,
    render: async (element: React.ReactElement) => {
      await act(async () => {
        root?.render(element);
      });
    },
    cleanup: async () => {
      await act(async () => {
        root?.unmount();
      });
      testWindow.document.body.innerHTML = "";
      testWindow.localStorage.clear();
    },
  };
}
