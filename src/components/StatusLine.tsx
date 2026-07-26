import type { LucideIcon } from "lucide-react";

type StatusLineProps = {
  icon: LucideIcon;
  label: string;
  value: string;
  state: "ready" | "idle" | "warning";
};

export function StatusLine({ icon: Icon, label, value, state }: StatusLineProps) {
  return (
    <div className="status-line">
      <Icon size={17} aria-hidden="true" />
      <span>{label}</span>
      <strong className={`status-value ${state}`}>
        <i aria-hidden="true" />
        {value}
      </strong>
    </div>
  );
}
