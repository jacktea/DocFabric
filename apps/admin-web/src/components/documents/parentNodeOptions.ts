import type { SpaceTreeNodeItem } from "../../types.ts";
import {
  buildSpaceTree,
  nodeLabel,
  type TreeBranchNode,
} from "../spaces/spaceTreeModel.ts";

export const ROOT_PARENT_VALUE = "__space_root__";

export interface ParentNodeOption {
  nodeId: string;
  label: string;
  kind: "folder" | "document";
  depth: number;
}

export function buildParentOptions(
  nodes: SpaceTreeNodeItem[],
): ParentNodeOption[] {
  const out: ParentNodeOption[] = [];
  const branches = buildSpaceTree(nodes);
  const walk = (list: TreeBranchNode[]) => {
    for (const branch of list) {
      if (branch.depth < 10) {
        out.push({
          nodeId: branch.node.nodeId,
          label: nodeLabel(branch.node),
          kind: branch.node.kind,
          depth: branch.depth,
        });
        walk(branch.children);
      }
    }
  };
  walk(branches);
  return out;
}
