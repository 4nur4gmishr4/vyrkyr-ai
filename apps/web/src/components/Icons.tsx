import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

export function VyrkyrHexMark(props: IconProps) {
  return (
    <svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true" {...props}>
      <polygon
        points="14,2 24.4,8 24.4,20 14,26 3.6,20 3.6,8"
        stroke="#F5F5F2"
        strokeWidth="1.6"
        strokeLinejoin="miter"
      />
      <path
        d="M8 14C8 11.4 10.9 11.4 14 14C17.1 16.6 20 16.6 20 14C20 11.4 17.1 11.4 14 14C10.9 16.6 8 16.6 8 14Z"
        stroke="#FF4500"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ExecuteArrowIcon(props: IconProps) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <path
        d="M8 13V3M8 3L3.5 7.5M8 3L12.5 7.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="square"
      />
    </svg>
  );
}

export function AbortSquareIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <rect x="3.5" y="3.5" width="9" height="9" fill="currentColor" />
    </svg>
  );
}

export function CopyIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <rect x="5" y="5" width="8" height="8" stroke="currentColor" strokeWidth="1.5" />
      <path d="M3 11V3H11" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <path d="M3 8.5L6.5 12L13 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" />
    </svg>
  );
}

export function RefreshIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <path d="M13 8A5 5 0 1 1 11.4 4.3" stroke="currentColor" strokeWidth="1.5" />
      <path d="M13 2.5V5.5H10" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function PencilIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <path d="M3 13H6L13 6L10 3L3 10V13Z" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function SpeakerIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <path d="M2.5 6H5.5L9.5 3V13L5.5 10H2.5V6Z" stroke="currentColor" strokeWidth="1.4" />
      <path d="M11.8 5.5A3.5 3.5 0 0 1 11.8 10.5" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function DownloadIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <path d="M8 2.5V10M8 10L5 7M8 10L11 7M3 13H13" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <path d="M3 4.5H13M6 2.5H10M5 4.5V13H11V4.5" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function SidebarIcon(props: IconProps) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <rect x="2" y="2.5" width="12" height="11" stroke="currentColor" strokeWidth="1.4" />
      <path d="M6 2.5V13.5" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function PanelIcon(props: IconProps) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <rect x="2" y="2.5" width="12" height="11" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10 2.5V13.5" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <path d="M8 3V13M3 8H13" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function LockIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <rect x="3" y="7" width="10" height="7" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5.5 7V5A2.5 2.5 0 0 1 10.5 5V7" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function ArrowLeftIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <path d="M12.5 8H3.5M3.5 8L7.5 4M3.5 8L7.5 12" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function UserIcon(props: IconProps) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <circle cx="8" cy="5.2" r="2.7" stroke="currentColor" strokeWidth="1.4" />
      <path d="M2.8 13.5C3.4 10.9 5.4 9.6 8 9.6C10.6 9.6 12.6 10.9 13.2 13.5" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}
