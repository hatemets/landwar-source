import { html, TemplateResult } from "lit";
import "../OfIcon";
import type { OfIconName } from "../OfIcon";

export type ButtonVariant =
  | "normal"
  | "red"
  | "green"
  | "indigo"
  | "yellow"
  | "sky";
export interface ActionButtonProps {
  onClick: (e: MouseEvent) => void;
  type?: ButtonVariant;
  icon: OfIconName;
  title: string;
  label: string;
  disabled?: boolean;
}

const TEXT_SIZE = "text-sm leading-5 font-medium text-balance";

const getButtonStyles = () => {
  const btnBase =
    "group w-full min-w-[50px] select-none flex flex-col items-center justify-center " +
    "gap-1 rounded-md px-2 py-2 text-center bg-gray-800 " +
    "transition-colors duration-150 " +
    "focus-visible:outline-2 focus-visible:outline-malibu-blue " +
    // A disabled button (on cooldown, already reported) is dimmed and does
    // not react to the pointer.
    "disabled:cursor-not-allowed disabled:opacity-50";

  return {
    normal: `${btnBase} text-gray-100 enabled:hover:bg-gray-700`,
    red: `${btnBase} text-red-300 enabled:hover:bg-gray-700`,
    green: `${btnBase} text-emerald-300 enabled:hover:bg-gray-700`,
    yellow: `${btnBase} text-amber-300 enabled:hover:bg-gray-700`,
    indigo: `${btnBase} text-indigo-300 enabled:hover:bg-gray-700`,
    sky: `${btnBase} text-sky-300 enabled:hover:bg-gray-700`,
  };
};

export const actionButton = (props: ActionButtonProps): TemplateResult => {
  const {
    onClick,
    type = "normal",
    icon,
    title,
    label,
    disabled = false,
  } = props;
  const buttonStyles = getButtonStyles();
  const buttonClass = buttonStyles[type];

  return html`
    <button
      @click=${onClick}
      class="${buttonClass}"
      title="${title}"
      type="button"
      aria-label="${title}"
      ?disabled=${disabled}
    >
      <of-icon name=${icon} size="20" class="shrink-0"></of-icon>
      <span class="${TEXT_SIZE}">${label}</span>
    </button>
  `;
};
