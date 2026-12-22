import React, { useState, useRef, useCallback } from "react";

import type { Agent } from "../hooks/use-agents";
import { useDismissablePopover } from "../hooks/use-dismissable-popover";
import {
  getAgentSwitchSettings,
  saveAgentSwitchSettings,
} from "../utils/agent-switch";
import type { AgentSwitchSettings } from "../utils/agent-switch";
import { hasText } from "../utils/values";

interface ApproveDropdownProps {
  onApprove: () => void;
  agents: Agent[];
  disabled?: boolean;
  isLoading?: boolean;
}

const getSelectedLabel = (
  setting: AgentSwitchSettings,
  agents: Agent[]
): string | null => {
  if (setting.switchTo === "disabled") {
    return null;
  }
  if (setting.switchTo === "custom" && hasText(setting.customName)) {
    return setting.customName;
  }
  const match = agents.find(
    (a) => a.id.toLowerCase() === setting.switchTo.toLowerCase()
  );
  return match?.name ?? setting.switchTo;
};

const isSelected = (agentId: string, setting: AgentSwitchSettings): boolean => {
  if (setting.switchTo === "custom") {
    return false;
  }
  if (setting.switchTo === "disabled") {
    return false;
  }
  return agentId.toLowerCase() === setting.switchTo.toLowerCase();
};

const Checkmark = () => (
  <svg
    className="h-3.5 w-3.5"
    fill="none"
    viewBox="0 0 24 24"
    stroke="currentColor"
    strokeWidth={2.5}
  >
    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
  </svg>
);

export const ApproveDropdown: React.FC<ApproveDropdownProps> = ({
  onApprove,
  agents,
  disabled = false,
  isLoading = false,
}) => {
  const [setting, setSetting] = useState<AgentSwitchSettings>(() =>
    getAgentSwitchSettings("plan")
  );
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Shared dismissal (outside pointerdown + Escape), active only while open —
  // the old always-on listeners were no-ops when closed. The hook consumes the
  // dismissing Escape so it cannot double as a host-ladder Escape.
  const dismiss = useCallback(() => {
    setIsOpen(false);
  }, []);
  useDismissablePopover({
    enabled: isOpen,
    ref: dropdownRef,
    onDismiss: dismiss,
  });

  const handleSelect = (newSetting: AgentSwitchSettings) => {
    setSetting(newSetting);
    saveAgentSwitchSettings(newSetting);
    setIsOpen(false);
  };

  const agentLabel = getSelectedLabel(setting, agents);
  const isNoSwitch = setting.switchTo === "disabled";
  const isCustom = setting.switchTo === "custom";
  const notFound =
    hasText(agentLabel) &&
    !isNoSwitch &&
    !isCustom &&
    !agents.some((a) => a.id.toLowerCase() === setting.switchTo.toLowerCase());

  const baseClasses = disabled
    ? "opacity-50 cursor-not-allowed bg-muted text-muted-foreground"
    : "bg-success text-success-foreground hover:opacity-90";

  const handleApproveClick = () => {
    setIsOpen(false);
    onApprove();
  };

  const renderIsLoadingContent = () => {
    if (isLoading) {
      return "Approving...";
    }
    if (hasText(agentLabel)) {
      return (
        <span className="flex items-center gap-1">
          Approve
          <span className="opacity-60">&rarr;</span>
          <span className="max-w-[120px] truncate">{agentLabel}</span>
          {notFound && <span className="text-[10px] opacity-60">(?)</span>}
        </span>
      );
    }
    return "Approve";
  };
  return (
    <div className="relative" ref={dropdownRef}>
      {/* Mobile: simple button */}
      <button
        type="button"
        onClick={handleApproveClick}
        disabled={disabled}
        className={`rounded-md px-2 py-1 text-xs font-medium transition-all md:hidden ${baseClasses}`}
      >
        {isLoading ? "..." : "OK"}
      </button>

      {/* Desktop: split button */}
      <div className="hidden items-stretch md:flex">
        <button
          type="button"
          onClick={handleApproveClick}
          disabled={disabled}
          className={`rounded-l-md px-2.5 py-1 text-xs font-medium transition-all ${baseClasses}`}
        >
          {renderIsLoadingContent()}
        </button>
        <button
          aria-label="Approval options"
          type="button"
          onClick={() => {
            setIsOpen(!isOpen);
          }}
          disabled={disabled}
          className={`border-success-foreground/20 rounded-r-md border-l px-1.5 py-1 text-xs transition-all ${baseClasses}`}
        >
          <svg
            className="h-3 w-3"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M19 9l-7 7-7-7"
            />
          </svg>
        </button>
      </div>

      {/* Dropdown */}
      {isOpen && (
        <div
          data-pn-dismissable-popover="true"
          className="border-border bg-popover absolute top-full right-0 z-[70] mt-1 w-52 overflow-hidden rounded-lg border py-1 shadow-xl"
        >
          <div className="text-muted-foreground/70 px-3 py-1.5 text-[10px] font-medium tracking-wider uppercase">
            Switch to agent
          </div>
          {agents.map((agent) => {
            const selected = isSelected(agent.id, setting);
            return (
              <button
                type="button"
                key={agent.id}
                onClick={() => {
                  handleSelect({ switchTo: agent.id });
                }}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
                  selected
                    ? "text-primary bg-primary/10 font-medium"
                    : "text-popover-foreground hover:bg-muted"
                }`}
              >
                <span className="w-4 flex-shrink-0">
                  {selected && <Checkmark />}
                </span>
                <span className="truncate">{agent.name}</span>
              </button>
            );
          })}
          {isCustom && hasText(setting.customName) && (
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
              }}
              className="text-primary bg-primary/10 flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs font-medium transition-colors"
            >
              <span className="w-4 flex-shrink-0">
                <Checkmark />
              </span>
              <span className="truncate">{setting.customName}</span>
              <span className="text-muted-foreground ml-auto text-[10px]">
                (custom)
              </span>
            </button>
          )}
          <div className="border-border my-1 border-t" />
          <button
            type="button"
            onClick={() => {
              handleSelect({ switchTo: "disabled" });
            }}
            className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
              isNoSwitch
                ? "text-primary bg-primary/10 font-medium"
                : "text-popover-foreground hover:bg-muted"
            }`}
          >
            <span className="w-4 flex-shrink-0">
              {isNoSwitch && <Checkmark />}
            </span>
            No switch
          </button>
        </div>
      )}
    </div>
  );
};
