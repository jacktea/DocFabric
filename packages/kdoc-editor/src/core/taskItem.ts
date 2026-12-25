// taskItem 节点的勾选交互（P2-T019）。KDoc Schema 的 checked 是既有字段，
// 但基线渲染输出裸 <li data-node="taskItem">，全仓库没有任何写入路径：
// 本模块补齐显示层（可点击复选框）与唯一的事务写入命令。文档 JSON 仍只含
// id/checked，NodeView 不改变序列化形状；checked 切换是普通 setNodeMarkup
// 事务，经既有 history 插件进入撤销/重做，也天然满足 P2-T018 的 onUpdate
// 门槛（真实勾选 docChanged 且 isEditable 才标脏，只读预览直接被守卫拒绝）。
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { ViewMutationRecord } from "@tiptap/pm/view";
import {
  isBlockEditableInView,
  subscribeBlockPermissionSync,
} from "./blockPermission.ts";

/** Toggle the `checked` attr of the task item at or containing `pos`.
 * Pure ProseMirror command shape (testable without DOM); the dispatched
 * transaction is a regular doc change and joins the undo history. */
export const toggleTaskItem = (
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  pos: number,
): boolean => {
  const itemType = state.schema.nodes.taskItem;
  if (!itemType) return false;
  const $pos = state.doc.resolve(pos);
  // Position before the item itself (NodeView getPos) or inside its content.
  for (let depth = $pos.depth; depth >= 0; depth--) {
    const node = $pos.node(depth);
    if (node.type === itemType) {
      if (dispatch)
        dispatch(
          state.tr.setNodeMarkup($pos.before(depth), undefined, {
            ...node.attrs,
            checked: !node.attrs.checked,
          }),
        );
      return true;
    }
  }
  const after = $pos.nodeAfter;
  if (after?.type === itemType) {
    if (dispatch)
      dispatch(
        state.tr.setNodeMarkup(pos, undefined, {
          ...after.attrs,
          checked: !after.attrs.checked,
        }),
      );
    return true;
  }
  return false;
};

type TaskItemProps = {
  node: ProseMirrorNode;
  editor: Editor;
  getPos: () => number | undefined;
};

/** taskItem NodeView: renders a real checkbox in front of the content.
 * The checkbox is the only click target; all its events are stopped from
 * ProseMirror so the caret and selection behavior stay untouched. A click in
 * an editable view flips the attr in a transaction and the DOM follows the
 * document (update); a click in a read-only view is canceled and writes
 * nothing (the P2-T018 preview must stay side-effect free). */
export class TaskItemNodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private node: ProseMirrorNode;
  private editor: Editor;
  private getPos: () => number | undefined;
  private checkbox: HTMLInputElement;
  private unsubscribePerm: () => void;

  constructor(props: TaskItemProps) {
    this.node = props.node;
    this.editor = props.editor;
    this.getPos = props.getPos;
    this.dom = document.createElement("li");
    this.dom.className = "kdoc-task";
    this.dom.setAttribute("data-node", "taskItem");
    if (typeof this.node.attrs.id === "string")
      this.dom.setAttribute("data-block-id", this.node.attrs.id);
    this.checkbox = document.createElement("input");
    this.checkbox.type = "checkbox";
    this.checkbox.className = "kdoc-task-checkbox";
    this.checkbox.setAttribute("contenteditable", "false");
    this.checkbox.tabIndex = -1;
    this.checkbox.setAttribute("aria-label", "切换任务勾选状态");
    this.checkbox.addEventListener("click", (event) => {
      const pos = this.getPos();
      // Read-only preview or readonly block (or a detached target): cancel the native toggle.
      if (!this.canEdit() || typeof pos !== "number") {
        event.preventDefault();
        return;
      }
      // Editable: let the native toggle stand and flip the attribute in a
      // transaction. preventDefault would be wrong here — the browser would
      // revert input.checked after our synchronous PM DOM sync, leaving the
      // checkbox visually unchecked while the doc says checked.
      toggleTaskItem(this.editor.state, this.editor.view.dispatch, pos);
    });
    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "kdoc-task-body";
    this.dom.append(this.checkbox, this.contentDOM);
    this.unsubscribePerm = subscribeBlockPermissionSync(this.editor?.view, () =>
      this.sync(),
    );
    this.sync();
  }

  private canEdit(): boolean {
    if (!this.editor.isEditable) return false;
    return isBlockEditableInView(this.editor.view, this.getPos);
  }

  private sync() {
    const checked = this.node.attrs.checked === true;
    this.checkbox.checked = checked;
    this.checkbox.disabled = !this.canEdit();
    this.dom.setAttribute("data-checked", String(checked));
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "taskItem") return false;
    this.node = node;
    if (typeof node.attrs.id === "string")
      this.dom.setAttribute("data-block-id", node.attrs.id);
    else this.dom.removeAttribute("data-block-id");
    this.sync();
    return true;
  }

  destroy() {
    this.unsubscribePerm();
  }

  stopEvent(event: Event): boolean {
    return this.checkbox.contains(event.target as Node);
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    // Only checkbox-internal mutations are ours; contentDOM must keep the
    // default ProseMirror coordination for typing/undo/redo.
    return this.checkbox.contains(mutation.target as Node);
  }
}
