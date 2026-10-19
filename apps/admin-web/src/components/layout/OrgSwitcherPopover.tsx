import React, { useState, useEffect, useRef } from "react";
import type { Organization, OperatorUser } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";

interface OrgSwitcherPopoverProps {
  currentOrg: Organization;
  organizations: Organization[];
  user: OperatorUser;
  onSelectOrg: (org: Organization) => void;
  onClose: () => void;
}

export const OrgSwitcherPopover: React.FC<OrgSwitcherPopoverProps> = ({
  currentOrg,
  organizations,
  user,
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
  }, [onClose]);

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
      className="absolute left-2.5 top-[calc(100%+6px)] w-72 bg-white rounded-lg border border-slate-200 shadow-xl z-50 flex flex-col overflow-hidden animate-in fade-in select-none text-slate-800"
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

      {/* Section Label */}
      <div className="px-2 py-1.5 text-[10px] font-semibold text-slate-400 tracking-wider uppercase border-b border-slate-50">
        所属企业与组织
      </div>

      {/* Organization List */}
      <div className="max-h-60 overflow-y-auto px-1.5 py-1 space-y-1">
        {filteredOrgs.map((org) => {
          const isSelected = org.id === currentOrg.id;
          return (
            <div
              key={org.id}
              onClick={() => {
                onSelectOrg(org);
                onClose();
              }}
              className={`flex items-start gap-2.5 p-2 rounded-md cursor-pointer transition-colors relative group ${
                isSelected
                  ? "bg-brand-50 border border-brand-200/80"
                  : "hover:bg-slate-50 border border-transparent hover:border-slate-100"
              }`}
            >
              <div
                className={`w-7 h-7 rounded text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-sm mt-0.5 ${
                  isSelected
                    ? "bg-brand-700"
                    : "bg-slate-700 group-hover:bg-slate-800"
                }`}
              >
                {org.name.slice(0, 1)}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900 truncate">
                    {org.name}
                  </span>
                  {isSelected ? (
                    <Icon name="check" size={16} className="text-brand-700" />
                  ) : (
                    <Icon
                      name="arrow_forward"
                      size={16}
                      className="text-slate-300 group-hover:text-slate-500 transition-colors"
                    />
                  )}
                </div>
                <div className="text-[11px] text-slate-500 truncate mt-0.5">
                  {org.projectsCount} 个项目 · {org.membersCount} 位成员
                </div>
                <div className="flex items-center gap-1.5 mt-1">
                  <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-medium bg-brand-100 text-brand-700">
                    {org.plan}
                  </span>
                  {isSelected && (
                    <span className="text-[10px] text-slate-400">
                      当前处于此组织
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Org Utilities Links */}
      <div className="p-1.5 border-t border-slate-100 space-y-0.5 text-xs">
        <button
          className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-slate-50 text-slate-600 hover:text-slate-900 transition-colors text-left cursor-pointer"
          onClick={() =>
            alert("【骨架占位】组织管理后台属于未来管理模块 (Phase 7)")
          }
        >
          <Icon name="settings_suggest" size={16} className="text-slate-400" />
          <span>前往组织管理后台</span>
        </button>
        <button
          className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-slate-50 text-slate-600 hover:text-slate-900 transition-colors text-left cursor-pointer"
          onClick={() =>
            alert("【骨架占位】成员管理与企业席位属于组织级治理模块 (Phase 7)")
          }
        >
          <Icon name="groups" size={16} className="text-slate-400" />
          <span>成员管理与企业席位</span>
        </button>
      </div>

      {/* Bottom Footer Action */}
      <div className="p-2 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-xs">
        <button
          onClick={() =>
            alert(
              "【骨架占位】创建新组织操作入口收敛于此，实际创建功能在 Phase 7 接入",
            )
          }
          className="flex items-center gap-1 text-brand-700 hover:text-brand-800 font-medium px-1.5 py-1 rounded hover:bg-brand-50 transition-colors cursor-pointer"
        >
          <Icon name="add" size={16} />
          <span>创建新组织</span>
        </button>
        <button
          onClick={() => alert("【骨架占位】加入组织属于未来邀请/身份集成流")}
          className="text-slate-600 hover:text-slate-900 px-2 py-1 rounded hover:bg-white transition-colors cursor-pointer"
        >
          加入组织
        </button>
      </div>
    </div>
  );
};
