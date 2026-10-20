import React, { useState, useEffect, useRef } from "react";
import type { Organization, OperatorUser } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";

interface OrgSwitcherPopoverProps {
  currentOrg: Organization;
  organizations: Organization[];
  user: OperatorUser;
  triggerRef?: React.RefObject<HTMLElement | null>;
  onSelectOrg: (org: Organization) => void;
  onClose: () => void;
}

export const OrgSwitcherPopover: React.FC<OrgSwitcherPopoverProps> = ({
  currentOrg,
  organizations,
  user,
  triggerRef,
  onSelectOrg,
  onClose,
}) => {
  const [searchTerm, setSearchTerm] = useState("");
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        triggerRef?.current?.focus();
      }
    };
    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [onClose, triggerRef]);

  const filteredOrgs = organizations.filter(
    (o) =>
      o.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      o.fullName.toLowerCase().includes(searchTerm.toLowerCase()),
  );

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="切换组织"
      className="absolute left-2.5 top-[calc(100%+6px)] w-76 bg-white rounded-lg border border-slate-200 shadow-xl z-50 flex flex-col overflow-hidden animate-in fade-in select-none text-slate-800"
    >
      {/* Top Search Header */}
      <div className="p-2.5 pb-2 bg-slate-50/60 border-b border-slate-100">
        <div className="relative flex items-center w-full">
          <Icon
            name="search"
            size={16}
            className="absolute left-2 text-slate-400"
          />
          <input
            ref={inputRef}
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="搜索所属组织..."
            className="w-full bg-white text-slate-800 text-xs rounded pl-7 pr-8 py-1.5 border border-slate-200 focus:outline-none placeholder:text-slate-400 font-sans shadow-inner"
          />
          <span className="absolute right-2 px-1 py-0.5 text-[9px] font-mono text-slate-400 bg-slate-100 rounded border border-slate-200">
            ESC
          </span>
        </div>
        <div className="flex items-center justify-between mt-2 px-1 text-[11px] text-slate-400">
          <span className="truncate max-w-[170px]">
            {user.name} ({user.email})
          </span>
          <span className="font-mono text-slate-500">
            {organizations.length} 个组织
          </span>
        </div>
      </div>

      {/* Section Label: 冻结决定——组织管理与所属组织 */}
      <div className="px-2.5 py-1.5 text-[10px] font-semibold text-slate-400 tracking-wider uppercase border-b border-slate-50">
        所属企业与组织
      </div>

      {/* Organization List */}
      <div className="max-h-60 overflow-y-auto px-1.5 py-1 space-y-1">
        {filteredOrgs.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-400">
            未找到匹配的组织
          </div>
        ) : (
          filteredOrgs.map((org) => {
            const isCurrent = org.id === currentOrg.id;
            return (
              <div
                key={org.id}
                onClick={() => {
                  onSelectOrg(org);
                  onClose();
                }}
                className={`p-2 rounded-md cursor-pointer transition-colors flex items-center justify-between ${
                  isCurrent
                    ? "bg-brand-50 border border-brand-200/80 text-brand-900"
                    : "hover:bg-slate-50 border border-transparent text-slate-700"
                }`}
              >
                <div className="flex items-center space-x-2.5 min-w-0">
                  <div
                    className={`w-7 h-7 rounded flex items-center justify-center font-bold text-xs shrink-0 ${
                      isCurrent
                        ? "bg-brand-700 text-white"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {org.name.slice(0, 1)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center space-x-1.5">
                      <span className="text-xs font-semibold truncate">
                        {org.name}
                      </span>
                      {org.badge && (
                        <span className="text-[10px] bg-brand-100 text-brand-700 px-1 rounded font-medium">
                          {org.badge}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-400 truncate mt-0.5">
                      {org.projectsCount} 个项目 · {org.membersCount} 位成员
                    </div>
                  </div>
                </div>

                {isCurrent && (
                  <Icon
                    name="check"
                    size={16}
                    className="text-brand-700 shrink-0 ml-2"
                  />
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Footer Notice: 冻结纠正 */}
      <div className="p-2 border-t border-slate-100 bg-slate-50 text-[10px] text-slate-500 flex items-center justify-between">
        <span>切换组织后将重新加载该组织的项目列表</span>
      </div>
    </div>
  );
};
